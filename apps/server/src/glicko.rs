//! Glicko-2 ratings (Mark Glickman, "Example of the Glicko-2 system",
//! 2013). Each game is its own rating period, so ratings move after every
//! game rather than in batches.

const SCALE: f64 = 173.7178;
/// Constrains how fast volatility changes. Glickman suggests 0.3 to 1.2.
const TAU: f64 = 0.5;
const EPSILON: f64 = 0.000_001;
pub const MIN_DEVIATION: f64 = 45.0;
pub const MAX_DEVIATION: f64 = 350.0;
/// Ratings with a larger deviation are shown as provisional.
pub const PROVISIONAL_DEVIATION: f64 = 110.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rating {
    pub rating: f64,
    pub deviation: f64,
    pub volatility: f64,
}

impl Default for Rating {
    fn default() -> Rating {
        Rating {
            rating: 1500.0,
            deviation: MAX_DEVIATION,
            volatility: 0.06,
        }
    }
}

impl Rating {
    pub fn shown(&self) -> i32 {
        self.rating.round() as i32
    }

    pub fn provisional(&self) -> bool {
        self.deviation > PROVISIONAL_DEVIATION
    }
}

fn g(phi: f64) -> f64 {
    1.0 / (1.0 + 3.0 * phi * phi / (std::f64::consts::PI * std::f64::consts::PI)).sqrt()
}

/// The player's new rating after `results`: each opponent's rating before
/// the games, and the score (1 win, 0.5 draw, 0 loss).
pub fn update(player: Rating, results: &[(Rating, f64)]) -> Rating {
    let mu = (player.rating - 1500.0) / SCALE;
    let phi = player.deviation / SCALE;
    let sigma = player.volatility;
    if results.is_empty() {
        let phi_star = (phi * phi + sigma * sigma).sqrt();
        return Rating {
            deviation: (phi_star * SCALE).clamp(MIN_DEVIATION, MAX_DEVIATION),
            ..player
        };
    }

    let mut v_inv = 0.0;
    let mut score_sum = 0.0;
    for &(opponent, score) in results {
        let mu_j = (opponent.rating - 1500.0) / SCALE;
        let g_j = g(opponent.deviation / SCALE);
        let expected = 1.0 / (1.0 + (-g_j * (mu - mu_j)).exp());
        v_inv += g_j * g_j * expected * (1.0 - expected);
        score_sum += g_j * (score - expected);
    }
    let v = 1.0 / v_inv;
    let delta = v * score_sum;

    // New volatility: solve f(x) = 0 with the Illinois algorithm.
    let a = (sigma * sigma).ln();
    let f = |x: f64| {
        let ex = x.exp();
        let d = phi * phi + v + ex;
        ex * (delta * delta - phi * phi - v - ex) / (2.0 * d * d) - (x - a) / (TAU * TAU)
    };
    let mut lo = a;
    let mut hi = if delta * delta > phi * phi + v {
        (delta * delta - phi * phi - v).ln()
    } else {
        let mut k = 1.0;
        while f(a - k * TAU) < 0.0 {
            k += 1.0;
        }
        a - k * TAU
    };
    let mut f_lo = f(lo);
    let mut f_hi = f(hi);
    while (hi - lo).abs() > EPSILON {
        let c = lo + (lo - hi) * f_lo / (f_hi - f_lo);
        let f_c = f(c);
        if f_c * f_hi <= 0.0 {
            lo = hi;
            f_lo = f_hi;
        } else {
            f_lo /= 2.0;
        }
        hi = c;
        f_hi = f_c;
    }
    let new_sigma = (lo / 2.0).exp();

    let phi_star = (phi * phi + new_sigma * new_sigma).sqrt();
    let new_phi = 1.0 / (1.0 / (phi_star * phi_star) + 1.0 / v).sqrt();
    let new_mu = mu + new_phi * new_phi * score_sum;
    Rating {
        rating: new_mu * SCALE + 1500.0,
        deviation: (new_phi * SCALE).clamp(MIN_DEVIATION, MAX_DEVIATION),
        volatility: new_sigma,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_glickmans_worked_example() {
        let player = Rating {
            rating: 1500.0,
            deviation: 200.0,
            volatility: 0.06,
        };
        let opp = |rating, deviation| Rating {
            rating,
            deviation,
            volatility: 0.06,
        };
        let new = update(
            player,
            &[
                (opp(1400.0, 30.0), 1.0),
                (opp(1550.0, 100.0), 0.0),
                (opp(1700.0, 300.0), 0.0),
            ],
        );
        assert!((new.rating - 1464.06).abs() < 0.01, "{new:?}");
        assert!((new.deviation - 151.52).abs() < 0.01, "{new:?}");
        assert!((new.volatility - 0.05999).abs() < 0.00001, "{new:?}");
    }

    #[test]
    fn winner_gains_and_loser_loses() {
        let a = Rating::default();
        let b = Rating::default();
        let a2 = update(a, &[(b, 1.0)]);
        let b2 = update(b, &[(a, 0.0)]);
        assert!(a2.rating > 1500.0 && b2.rating < 1500.0);
        assert!((a2.rating - 1500.0 - (1500.0 - b2.rating)).abs() < 1e-9);
        assert!(a2.deviation < 350.0);
        let draw = update(a, &[(b, 0.5)]);
        assert!((draw.rating - 1500.0).abs() < 1e-9);
    }
}
