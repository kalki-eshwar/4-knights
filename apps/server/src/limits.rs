//! Where a connection comes from, for limits per address.

use std::net::{IpAddr, Ipv4Addr};

use axum::http::HeaderMap;

/// The unit limits are counted in: an IPv4 address, or an IPv6 /64 (a home
/// or phone is usually given a whole /64, so single addresses are cheap).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IpKey {
    V4(Ipv4Addr),
    V6(u64),
}

impl From<IpAddr> for IpKey {
    fn from(ip: IpAddr) -> IpKey {
        match ip.to_canonical() {
            IpAddr::V4(a) => IpKey::V4(a),
            IpAddr::V6(a) => IpKey::V6((u128::from(a) >> 64) as u64),
        }
    }
}

/// The client's address. Behind a reverse proxy every connection comes
/// from the proxy, so with `trust_proxy` the address the proxy reports is
/// used: the last entry of `X-Forwarded-For` (the one the proxy added;
/// earlier entries come from the client and can be made up), else
/// `X-Real-IP`. Without `trust_proxy` those headers are ignored, as anyone
/// could send them.
pub fn client_ip(peer: IpAddr, headers: &HeaderMap, trust_proxy: bool) -> IpAddr {
    if !trust_proxy {
        return peer;
    }
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    let forwarded = headers
        .get_all("x-forwarded-for")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .next_back()
        .and_then(|v| v.trim().parse().ok());
    forwarded
        .or_else(|| header("x-real-ip").and_then(|v| v.trim().parse().ok()))
        .unwrap_or(peer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ipv6_counts_per_64_and_mapped_ipv4_as_ipv4() {
        let a: IpAddr = "2001:db8:1:2::1".parse().unwrap();
        let b: IpAddr = "2001:db8:1:2:ffff::9".parse().unwrap();
        let c: IpAddr = "2001:db8:1:3::1".parse().unwrap();
        assert_eq!(IpKey::from(a), IpKey::from(b));
        assert_ne!(IpKey::from(a), IpKey::from(c));
        let v4: IpAddr = "203.0.113.7".parse().unwrap();
        let mapped: IpAddr = "::ffff:203.0.113.7".parse().unwrap();
        assert_eq!(IpKey::from(v4), IpKey::from(mapped));
    }

    #[test]
    fn proxy_headers_only_count_when_trusted() {
        let peer: IpAddr = "127.0.0.1".parse().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-for", "1.1.1.1, 198.51.100.4".parse().unwrap());
        assert_eq!(client_ip(peer, &headers, false), peer);
        // The last entry is the one the proxy added.
        assert_eq!(
            client_ip(peer, &headers, true),
            "198.51.100.4".parse::<IpAddr>().unwrap()
        );
        let mut real = HeaderMap::new();
        real.insert("x-real-ip", "198.51.100.9".parse().unwrap());
        assert_eq!(
            client_ip(peer, &real, true),
            "198.51.100.9".parse::<IpAddr>().unwrap()
        );
        let mut junk = HeaderMap::new();
        junk.insert("x-forwarded-for", "not an address".parse().unwrap());
        assert_eq!(client_ip(peer, &junk, true), peer);
    }
}
