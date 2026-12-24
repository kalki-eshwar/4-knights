//! Storage for what people keep on the server: files the app encrypted
//! before sending. The server knows whose a file is, how large it is and
//! when it changed; not its name, and nothing of what is in it.
//!
//! Contents are files in a folder of their own, beside the database, which
//! lists them. A new version is written under a new name and the database
//! switched to it, so a crash leaves the old version whole; files nobody
//! lists are cleared out at the next start.
//!
//! There is a limit for each person and one for all of them together, and
//! some of the disk is always left free: the server runs on a machine whose
//! disk must neither fill up nor grow. So does a month's downloads.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use crate::store::{Store, StoreError, UserId, unix_now};

pub const GB: u64 = 1_000_000_000;
/// The largest single file. The app splits up anything larger.
pub const MAX_OBJECT: u64 = 32_000_000;
/// Files one person can have.
pub const MAX_OBJECTS: u64 = 20_000;
/// Files one person can be sending at once.
const UPLOADS_AT_ONCE: u32 = 4;
/// What is downloaded is written down this often, in bytes.
const TRAFFIC_STEP: u64 = 16_000_000;
/// From this share of a limit on, the log (and `/api/status`) say so.
pub const WARN_PERCENT: u64 = 70;

#[derive(Debug, Clone)]
pub struct Settings {
    pub dir: PathBuf,
    /// Bytes each person can keep.
    pub per_person: u64,
    /// Bytes everybody together can keep.
    pub total: u64,
    /// Bytes of the disk always left free.
    pub keep_free: u64,
    /// Bytes everybody together can download in a calendar month.
    pub monthly_download: u64,
    /// Only people with an invitation can keep files.
    pub by_invitation: bool,
}

impl Settings {
    pub fn new(dir: PathBuf) -> Settings {
        Settings {
            dir,
            per_person: 10 * GB,
            total: 30 * GB,
            keep_free: 6 * GB,
            monthly_download: 4_000 * GB,
            by_invitation: true,
        }
    }
}

/// Why something was not stored or sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Full {
    Yours,
    TooManyFiles,
    Everybodys,
    Busy,
    Month,
}

impl Full {
    pub fn message(self) -> &'static str {
        match self {
            Full::Yours => "Your cloud storage is full.",
            Full::TooManyFiles => "There are too many files in your cloud storage.",
            Full::Everybodys => {
                "The server has no room left for anyone's files at the moment. Nothing on this device is lost."
            }
            Full::Busy => "Too many uploads at once.",
            Full::Month => {
                "The server has sent as much as it may this month. Your files are safe; try again next month."
            }
        }
    }
}

#[derive(Default)]
struct Sending {
    /// Bytes on their way in, from everybody and per person (with how many
    /// uploads they are).
    total: u64,
    people: HashMap<UserId, (u64, u32)>,
}

#[derive(Default)]
struct Traffic {
    month: i64,
    bytes: u64,
    unsaved: u64,
}

pub struct Cloud {
    settings: Settings,
    sending: Mutex<Sending>,
    traffic: Mutex<Traffic>,
}

/// Room set aside for one upload, given back when dropped.
pub struct Room<'a> {
    cloud: &'a Cloud,
    user: UserId,
    bytes: u64,
}

impl Drop for Room<'_> {
    fn drop(&mut self) {
        let mut s = lock(&self.cloud.sending);
        s.total = s.total.saturating_sub(self.bytes);
        if let Some((bytes, uploads)) = s.people.get_mut(&self.user) {
            *bytes = bytes.saturating_sub(self.bytes);
            *uploads -= 1;
            if *uploads == 0 {
                s.people.remove(&self.user);
            }
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Months since year 0, in UTC.
fn month_of(unix: i64) -> i64 {
    // Days to a civil date (Howard Hinnant's algorithm), to the month.
    let z = unix.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (month, year) = if mp < 10 {
        (mp + 3, yoe + era * 400)
    } else {
        (mp - 9, yoe + era * 400 + 1)
    };
    year * 12 + month - 1
}

/// Bytes free on the disk `dir` is on.
#[cfg(unix)]
fn free_space(dir: &Path) -> u64 {
    rustix::fs::statvfs(dir).map_or(0, |s| s.f_bavail.saturating_mul(s.f_frsize))
}

#[cfg(not(unix))]
fn free_space(_: &Path) -> u64 {
    u64::MAX
}

/// How full the server is, in percent of its own limits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fullness {
    pub storage: u64,
    pub month: u64,
}

impl Cloud {
    /// Opens the folder and clears out what the database does not list:
    /// uploads that were cut off, and versions replaced just before a crash.
    pub fn open(settings: Settings, store: &Store) -> io::Result<Cloud> {
        let tmp = settings.dir.join("tmp");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp)?;
        let listed = store.object_files().map_err(io::Error::other)?;
        for person in std::fs::read_dir(&settings.dir)?.flatten() {
            let Ok(user) = person.file_name().to_string_lossy().parse::<UserId>() else {
                continue;
            };
            let mut left = false;
            for file in std::fs::read_dir(person.path())?.flatten() {
                let name = file.file_name().to_string_lossy().into_owned();
                if listed.contains(&(user, name)) {
                    left = true;
                } else {
                    let _ = std::fs::remove_file(file.path());
                }
            }
            if !left {
                let _ = std::fs::remove_dir(person.path());
            }
        }
        let month = month_of(unix_now());
        let bytes = store.traffic(month).map_err(io::Error::other)?;
        Ok(Cloud {
            settings,
            sending: Mutex::default(),
            traffic: Mutex::new(Traffic {
                month,
                bytes,
                unsaved: 0,
            }),
        })
    }

    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// Where a new upload is written until it is complete.
    pub fn upload_path(&self, name: &str) -> PathBuf {
        self.settings.dir.join("tmp").join(name)
    }

    pub fn person_dir(&self, user: UserId) -> PathBuf {
        self.settings.dir.join(user.to_string())
    }

    pub fn file(&self, user: UserId, name: &str) -> PathBuf {
        self.person_dir(user).join(name)
    }

    /// Sets aside room for `bytes` that replace `replaced` of the user's.
    pub fn room(
        &self,
        store: &Store,
        user: UserId,
        bytes: u64,
        replaced: Option<u64>,
    ) -> Result<Result<Room<'_>, Full>, StoreError> {
        let mut s = lock(&self.sending);
        let (used, files) = store.usage(user)?;
        let everybody = store.usage_of_all()?;
        let (mine, uploads) = s.people.get(&user).copied().unwrap_or_default();
        let old = replaced.unwrap_or(0);
        let full = if uploads >= UPLOADS_AT_ONCE {
            Some(Full::Busy)
        } else if used.saturating_sub(old) + mine + bytes > self.settings.per_person {
            Some(Full::Yours)
        } else if replaced.is_none() && files + u64::from(uploads) >= MAX_OBJECTS {
            Some(Full::TooManyFiles)
        // The version being replaced is on the disk until the new one is.
        } else if everybody + s.total + bytes > self.settings.total
            || free_space(&self.settings.dir) < self.settings.keep_free + s.total + bytes
        {
            Some(Full::Everybodys)
        } else {
            None
        };
        if let Some(full) = full {
            return Ok(Err(full));
        }
        s.total += bytes;
        let mine = s.people.entry(user).or_default();
        mine.0 += bytes;
        mine.1 += 1;
        Ok(Ok(Room {
            cloud: self,
            user,
            bytes,
        }))
    }

    /// Counts bytes about to be sent, or says that the month's are used up.
    pub fn send(&self, store: &Store, bytes: u64) -> Result<(), Full> {
        self.send_at(store, bytes, unix_now())
    }

    fn send_at(&self, store: &Store, bytes: u64, now: i64) -> Result<(), Full> {
        let mut t = lock(&self.traffic);
        let month = month_of(now);
        if month != t.month {
            *t = Traffic {
                month,
                ..Traffic::default()
            };
        }
        if t.bytes + bytes > self.settings.monthly_download {
            return Err(Full::Month);
        }
        t.bytes += bytes;
        t.unsaved += bytes;
        if t.unsaved >= TRAFFIC_STEP {
            self.save_traffic(&mut t, store);
        }
        Ok(())
    }

    /// Counts bytes that were sent whatever the month's limit.
    pub fn count(&self, bytes: u64) {
        let mut t = lock(&self.traffic);
        let month = month_of(unix_now());
        if month != t.month {
            *t = Traffic {
                month,
                ..Traffic::default()
            };
        }
        t.bytes += bytes;
        t.unsaved += bytes;
    }

    /// Whether as much was sent this month as may be.
    pub fn used_up(&self) -> bool {
        lock(&self.traffic).bytes >= self.settings.monthly_download
    }

    fn save_traffic(&self, t: &mut Traffic, store: &Store) {
        match store.set_traffic(t.month, t.bytes) {
            Ok(()) => t.unsaved = 0,
            Err(e) => eprintln!("store error: {e}"),
        }
    }

    /// Writes down what was sent; called now and then, and before stopping.
    pub fn flush(&self, store: &Store) {
        let mut t = lock(&self.traffic);
        if t.unsaved > 0 {
            self.save_traffic(&mut t, store);
        }
    }

    pub fn fullness(&self, store: &Store) -> Result<Fullness, StoreError> {
        let used = store.usage_of_all()?;
        let percent = |part: u64, of: u64| (part.saturating_mul(100) / of.max(1)).min(100);
        // The disk can run out before the limit does, if other things fill it.
        let free = free_space(&self.settings.dir).saturating_sub(self.settings.keep_free);
        let room = self.settings.total.min(used.saturating_add(free));
        Ok(Fullness {
            storage: percent(used, room),
            month: percent(lock(&self.traffic).bytes, self.settings.monthly_download),
        })
    }
}

/// Whether this can be a file's name on the server: 32 hex digits the app
/// derives from its key.
pub fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn months_follow_the_calendar() {
        assert_eq!(month_of(0), 1970 * 12);
        assert_eq!(month_of(-1), 1969 * 12 + 11);
        // 2024-02-29 23:59:59 and the second after.
        assert_eq!(month_of(1_709_251_199), 2024 * 12 + 1);
        assert_eq!(month_of(1_709_251_200), 2024 * 12 + 2);
        // 2026-12-31 and 2027-01-01.
        assert_eq!(month_of(1_798_761_599), 2026 * 12 + 11);
        assert_eq!(month_of(1_798_761_600), 2027 * 12);
    }

    #[test]
    fn downloads_stop_at_the_months_limit_and_start_again() {
        let dir = std::env::temp_dir().join(format!("sq-cloud-month-{}", std::process::id()));
        let store = Store::open_in_memory().unwrap();
        let settings = Settings {
            monthly_download: 100,
            ..Settings::new(dir.clone())
        };
        let cloud = Cloud::open(settings.clone(), &store).unwrap();
        let now = unix_now();
        cloud.send_at(&store, 60, now).unwrap();
        assert_eq!(cloud.send_at(&store, 60, now), Err(Full::Month));
        cloud.send_at(&store, 40, now).unwrap();
        // It is remembered across a restart, and forgotten the next month.
        cloud.flush(&store);
        let again = Cloud::open(settings, &store).unwrap();
        assert_eq!(again.send_at(&store, 1, now), Err(Full::Month));
        again.send_at(&store, 100, now + 32 * 86_400).unwrap();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn room_is_held_while_uploading_and_given_back() {
        let dir = std::env::temp_dir().join(format!("sq-cloud-room-{}", std::process::id()));
        let store = Store::open_in_memory().unwrap();
        let settings = Settings {
            per_person: 100,
            total: 150,
            keep_free: 0,
            ..Settings::new(dir.clone())
        };
        let cloud = Cloud::open(settings, &store).unwrap();
        let first = cloud.room(&store, 1, 80, None).unwrap().ok().unwrap();
        assert_eq!(
            cloud.room(&store, 1, 30, None).unwrap().err(),
            Some(Full::Yours)
        );
        assert_eq!(
            cloud.room(&store, 2, 80, None).unwrap().err(),
            Some(Full::Everybodys)
        );
        drop(first);
        assert!(cloud.room(&store, 2, 80, None).unwrap().is_ok());
        let _ = std::fs::remove_dir_all(dir);
    }
}
