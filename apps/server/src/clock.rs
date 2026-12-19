//! Chess clocks kept by the server, so a slow or dishonest client cannot
//! gain time.

use std::time::{Duration, Instant};

use sq_rules::Color;

use crate::protocol::{ClockState, TimeControl};

#[derive(Debug, Clone)]
pub struct Clock {
    increment: Duration,
    remaining: [Duration; 2],
    /// The side whose clock is running, and since when.
    running: Option<(Color, Instant)>,
}

impl Clock {
    pub fn new(tc: TimeControl) -> Clock {
        let initial = Duration::from_secs(u64::from(tc.initial));
        Clock {
            increment: Duration::from_secs(u64::from(tc.increment)),
            remaining: [initial; 2],
            running: None,
        }
    }

    pub fn remaining(&self, side: Color, now: Instant) -> Duration {
        let left = self.remaining[side.index()];
        match self.running {
            Some((s, since)) if s == side => {
                left.saturating_sub(now.saturating_duration_since(since))
            }
            _ => left,
        }
    }

    pub fn running(&self) -> Option<Color> {
        self.running.map(|(s, _)| s)
    }

    /// When the running side's flag falls.
    pub fn deadline(&self) -> Option<Instant> {
        self.running
            .map(|(s, since)| since + self.remaining[s.index()])
    }

    pub fn is_flagged(&self, side: Color, now: Instant) -> bool {
        self.running() == Some(side) && self.remaining(side, now).is_zero()
    }

    /// Ends `side`'s turn: charges the time used, adds the increment and
    /// starts the opponent's clock if `start_next`.
    ///
    /// The increment is added for the free first moves too. Without it a
    /// game with no base time (0+2, say) would start White's clock at zero
    /// and White would lose on time before making a second move.
    pub fn switch(&mut self, side: Color, now: Instant, start_next: bool) {
        self.remaining[side.index()] = self.remaining(side, now) + self.increment;
        self.running = start_next.then_some((side.other(), now));
    }

    /// Stops both clocks, keeping the time left.
    pub fn stop(&mut self, now: Instant) {
        if let Some((s, _)) = self.running {
            self.remaining[s.index()] = self.remaining(s, now);
        }
        self.running = None;
    }

    pub fn state(&self, now: Instant) -> ClockState {
        ClockState {
            white: self.remaining(Color::White, now).as_millis() as u64,
            black: self.remaining(Color::Black, now).as_millis() as u64,
            running: self.running().map(Into::into),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn secs(s: u64) -> Duration {
        Duration::from_secs(s)
    }

    #[test]
    fn charges_time_and_adds_increment() {
        let t0 = Instant::now();
        let mut clock = Clock::new(TimeControl {
            initial: 60,
            increment: 2,
        });
        // The first two moves are free (but still earn the increment);
        // then White's clock starts.
        clock.switch(Color::White, t0, false);
        clock.switch(Color::Black, t0 + secs(5), true);
        assert_eq!(clock.running(), Some(Color::White));
        assert_eq!(clock.remaining(Color::Black, t0 + secs(5)), secs(62));
        assert_eq!(clock.remaining(Color::White, t0 + secs(15)), secs(52));
        clock.switch(Color::White, t0 + secs(15), true);
        assert_eq!(clock.remaining(Color::White, t0 + secs(99)), secs(54));
        assert_eq!(clock.deadline(), Some(t0 + secs(77)));
        assert!(!clock.is_flagged(Color::Black, t0 + secs(76)));
        assert!(clock.is_flagged(Color::Black, t0 + secs(77)));
        clock.stop(t0 + secs(20));
        assert_eq!(clock.remaining(Color::Black, t0 + secs(99)), secs(57));
        assert_eq!(clock.running(), None);
    }

    #[test]
    fn no_base_time_still_gives_the_increment() {
        let t0 = Instant::now();
        let mut clock = Clock::new(TimeControl {
            initial: 0,
            increment: 2,
        });
        clock.switch(Color::White, t0, false);
        clock.switch(Color::Black, t0 + secs(1), true);
        assert_eq!(clock.remaining(Color::White, t0 + secs(1)), secs(2));
        assert!(!clock.is_flagged(Color::White, t0 + secs(2)));
    }
}
