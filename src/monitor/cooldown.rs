//! Limits how often the daemon relogins one device on its own. The automatic
//! relogin that reaches `monitor.relogin_limit` within the window pauses the
//! device's automatic relogins for the cooldown; manual relogins neither
//! count nor wait.

use crate::config::MonitorConfig;
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// The configured relogin limit of every device.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CooldownPolicy {
    /// Automatic relogins allowed within `window`; the one that reaches it
    /// starts the cooldown.
    pub limit: u32,
    pub window: Duration,
    /// How long the device's automatic relogins then stay paused.
    pub cooldown: Duration,
}

impl CooldownPolicy {
    /// The configured policy, or `None` when `monitor.relogin_limit` is unset.
    pub fn from_config(monitor: &MonitorConfig) -> Option<Self> {
        monitor.relogin_limit.map(|limit| Self {
            limit,
            window: Duration::from_secs(monitor.relogin_window_secs),
            cooldown: Duration::from_secs(monitor.relogin_cooldown_secs),
        })
    }
}

/// Each device's recent automatic relogins and cooldown, by device IP. It is
/// kept in memory only, so restarting the daemon ends every cooldown.
pub struct ReloginCooldown {
    policy: Option<CooldownPolicy>,
    devices: Mutex<HashMap<String, DeviceHistory>>,
}

#[derive(Default)]
struct DeviceHistory {
    /// Start times of the automatic relogins counted toward the limit.
    attempts: Vec<Instant>,
    /// When the device's latest cooldown began.
    paused_at: Option<Instant>,
}

impl ReloginCooldown {
    /// Enforces `policy`; without one no device is ever paused.
    pub fn new(policy: Option<CooldownPolicy>) -> Self {
        Self {
            policy,
            devices: Mutex::default(),
        }
    }

    /// Time left before the device may be relogged automatically again, or
    /// `None` when it is not paused.
    pub fn remaining(&self, device_ip: &str) -> Option<Duration> {
        self.remaining_at(device_ip, Instant::now())
    }

    /// Counts an automatic relogin of the device that starts now. Returns the
    /// policy when this relogin reaches the limit and so starts a cooldown.
    pub fn record(&self, device_ip: &str) -> Option<CooldownPolicy> {
        self.record_at(device_ip, Instant::now())
    }

    fn remaining_at(&self, device_ip: &str, now: Instant) -> Option<Duration> {
        let policy = self.policy?;
        let paused_at = self.devices().get(device_ip)?.paused_at?;
        let elapsed = now.saturating_duration_since(paused_at);
        policy
            .cooldown
            .checked_sub(elapsed)
            .filter(|left| !left.is_zero())
    }

    fn record_at(&self, device_ip: &str, now: Instant) -> Option<CooldownPolicy> {
        let policy = self.policy?;
        let mut devices = self.devices();
        let history = devices.entry(device_ip.to_string()).or_default();
        history
            .attempts
            .retain(|&start| now.saturating_duration_since(start) < policy.window);
        history.attempts.push(now);
        if history.attempts.len() < policy.limit as usize {
            return None;
        }

        // The count starts over, so the whole limit is available again once
        // the cooldown ends.
        history.attempts.clear();
        history.paused_at = Some(now);
        Some(policy)
    }

    fn devices(&self) -> MutexGuard<'_, HashMap<String, DeviceHistory>> {
        // Every update is a single step, so the map is consistent even if a
        // holder panicked.
        self.devices.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::{CooldownPolicy, ReloginCooldown};
    use crate::config::MonitorConfig;
    use std::time::{Duration, Instant};

    const MINUTE: Duration = Duration::from_secs(60);
    const DEVICE: &str = "192.0.2.1";

    fn policy(limit: u32) -> CooldownPolicy {
        CooldownPolicy {
            limit,
            window: 60 * MINUTE,
            cooldown: 30 * MINUTE,
        }
    }

    #[test]
    fn policy_follows_the_monitor_config() {
        let mut monitor = MonitorConfig::default();
        assert_eq!(CooldownPolicy::from_config(&monitor), None);

        monitor.relogin_limit = Some(3);
        monitor.relogin_window_secs = 600;
        monitor.relogin_cooldown_secs = 1200;
        assert_eq!(
            CooldownPolicy::from_config(&monitor),
            Some(CooldownPolicy {
                limit: 3,
                window: 10 * MINUTE,
                cooldown: 20 * MINUTE,
            })
        );
    }

    #[test]
    fn the_relogin_that_reaches_the_limit_starts_the_cooldown() {
        let cooldown = ReloginCooldown::new(Some(policy(3)));
        let start = Instant::now();

        assert_eq!(cooldown.record_at(DEVICE, start), None);
        assert_eq!(cooldown.record_at(DEVICE, start + 10 * MINUTE), None);
        assert_eq!(cooldown.remaining_at(DEVICE, start + 10 * MINUTE), None);
        assert_eq!(
            cooldown.record_at(DEVICE, start + 20 * MINUTE),
            Some(policy(3))
        );

        assert_eq!(
            cooldown.remaining_at(DEVICE, start + 20 * MINUTE),
            Some(30 * MINUTE)
        );
        assert_eq!(
            cooldown.remaining_at(DEVICE, start + 45 * MINUTE),
            Some(5 * MINUTE)
        );
        assert_eq!(cooldown.remaining_at(DEVICE, start + 50 * MINUTE), None);
    }

    #[test]
    fn relogins_older_than_the_window_no_longer_count() {
        let cooldown = ReloginCooldown::new(Some(policy(2)));
        let start = Instant::now();

        assert_eq!(cooldown.record_at(DEVICE, start), None);
        // The first relogin has left the window, so this is the only one in it.
        assert_eq!(cooldown.record_at(DEVICE, start + 60 * MINUTE), None);
        assert_eq!(
            cooldown.record_at(DEVICE, start + 61 * MINUTE),
            Some(policy(2))
        );
    }

    #[test]
    fn the_whole_limit_is_available_again_after_the_cooldown() {
        let cooldown = ReloginCooldown::new(Some(policy(2)));
        let start = Instant::now();
        cooldown.record_at(DEVICE, start);
        assert!(cooldown.record_at(DEVICE, start).is_some());

        // Still inside the window of the relogins that started the cooldown.
        let resumed = start + 31 * MINUTE;
        assert_eq!(cooldown.remaining_at(DEVICE, resumed), None);
        assert_eq!(cooldown.record_at(DEVICE, resumed), None);
        assert_eq!(cooldown.remaining_at(DEVICE, resumed), None);
        assert!(cooldown.record_at(DEVICE, resumed + MINUTE).is_some());
    }

    #[test]
    fn devices_are_limited_independently() {
        let cooldown = ReloginCooldown::new(Some(policy(1)));
        let start = Instant::now();

        assert!(cooldown.record_at(DEVICE, start).is_some());
        assert!(cooldown.remaining_at(DEVICE, start).is_some());
        assert_eq!(cooldown.remaining_at("192.0.2.2", start), None);
    }

    #[test]
    fn without_a_policy_no_device_is_paused() {
        let cooldown = ReloginCooldown::new(None);
        let start = Instant::now();

        for _ in 0..100 {
            assert_eq!(cooldown.record_at(DEVICE, start), None);
        }
        assert_eq!(cooldown.remaining_at(DEVICE, start), None);
    }
}
