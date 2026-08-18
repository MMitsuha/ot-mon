use crate::api::device::DeviceClient;
use crate::api::srun::SrunClient;
use crate::config::{Config, DeviceConfig};
use crate::db::models::{DialStatusDoc, HardwareStatusDoc, PppoeStatusDoc};
use crate::db::mongo::MongoStore;
use crate::monitor::relogin;
use crate::notify::events::NotifyMessage;
use bson::DateTime;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

/// Key: (device_ip, line_tag)
type DisconnectCounters = HashMap<(String, String), u32>;

/// Per-device reachability state used to make device-unreachable notifications
/// edge-triggered instead of level-triggered.
enum DeviceAlertState {
    Ok,
    Unreachable { since: Instant },
}

/// Key: device_ip
type AlertStates = HashMap<String, DeviceAlertState>;

/// Immutable dependencies and config needed for a single poll round.
struct PollDeps<'a> {
    device_client: &'a DeviceClient,
    srun: &'a SrunClient,
    mongo: &'a MongoStore,
    notify_tx: &'a mpsc::Sender<NotifyMessage>,
    threshold: u32,
}

/// Mutable state threaded through successive poll rounds.
struct PollState {
    counters: DisconnectCounters,
    alert_states: AlertStates,
}

impl PollState {
    fn new() -> Self {
        Self {
            counters: HashMap::new(),
            alert_states: HashMap::new(),
        }
    }

    fn reset_device_counters(&mut self, device_ip: &str) {
        self.counters.retain(|(ip, _), _| ip != device_ip);
    }

    fn update_disconnect_counters(
        &mut self,
        device_ip: &str,
        lines: &[crate::api::types::DialStatus],
    ) {
        let observed: HashMap<_, _> = lines
            .iter()
            .map(|line| {
                (
                    line.line_key(),
                    !line.is_connected() && !line.macaddr.is_empty(),
                )
            })
            .collect();

        // Missing lines break the consecutive sequence and should not leave
        // stale counters behind when the device configuration changes.
        self.counters
            .retain(|(ip, line), _| ip != device_ip || observed.contains_key(line));

        for (line, disconnected) in observed {
            let key = (device_ip.to_string(), line);
            if disconnected {
                self.counters
                    .entry(key)
                    .and_modify(|counter| *counter = counter.saturating_add(1))
                    .or_insert(1);
            } else {
                self.counters.remove(&key);
            }
        }
    }
}

async fn poll_network_status(device: &DeviceConfig, deps: &PollDeps<'_>, state: &mut PollState) {
    let status = match deps.device_client.get_pppoe_status(&device.ip).await {
        Ok(status) => status,
        Err(e) => {
            handle_poll_failure(device, e.to_string(), state, deps.notify_tx).await;
            return;
        }
    };

    // Poll succeeded: if we were previously unreachable, emit a recovery notification.
    if let Some(DeviceAlertState::Unreachable { since }) = state.alert_states.get(&device.ip) {
        let outage = since.elapsed();
        tracing::info!(
            device = %device.name,
            outage_secs = outage.as_secs(),
            "设备已恢复可达"
        );
        let _ = deps
            .notify_tx
            .send(NotifyMessage::DeviceRecovered {
                device_name: device.name.clone(),
                outage,
            })
            .await;
    }
    state
        .alert_states
        .insert(device.ip.clone(), DeviceAlertState::Ok);

    let doc = PppoeStatusDoc {
        device_ip: device.ip.clone(),
        device_name: device.name.clone(),
        timestamp: DateTime::now(),
        connectedline: status.connectedline,
        totalline: status.totalline,
        multidial: status
            .multidial
            .iter()
            .map(|d| DialStatusDoc {
                tag: d.line_key(),
                status: d.status.clone(),
                username: d.username.clone(),
                ipaddr: d.ipaddr.clone(),
                macaddr: d.macaddr.clone(),
                nic: d.nic.clone(),
                lineid: d.lineid,
                downspeed: d.downspeed,
                upspeed: d.upspeed,
                errcode: d.errcode,
                errmsg: d.errmsg.clone(),
                proto: d.proto.clone(),
            })
            .collect(),
    };
    if let Err(e) = deps.mongo.insert_status(doc).await {
        tracing::error!(device = %device.name, error = %e, "保存状态到 MongoDB 失败");
    }

    state.update_disconnect_counters(&device.ip, &status.multidial);

    let lines_over_threshold: HashSet<_> = status
        .multidial
        .iter()
        .filter(|d| {
            let key = (device.ip.clone(), d.line_key());
            state.counters.get(&key).copied().unwrap_or(0) >= deps.threshold
        })
        .map(|line| line.line_key())
        .collect();

    if !lines_over_threshold.is_empty() && !device.dry {
        tracing::warn!(
            device = %device.name,
            count = lines_over_threshold.len(),
            threshold = deps.threshold,
            "断线次数达到阈值，开始批量重拨"
        );

        let detail = status
            .multidial
            .iter()
            .filter(|line| lines_over_threshold.contains(&line.line_key()))
            .map(|d| {
                let key = (device.ip.clone(), d.line_key());
                let cnt = state.counters.get(&key).copied().unwrap_or(0);
                format!(
                    "  {} ({}) [{}]: {} (连续断线 {}次)",
                    d.line_key(),
                    d.macaddr,
                    d.ipaddr,
                    d.status,
                    cnt
                )
            })
            .collect::<Vec<_>>()
            .join("\n");

        let _ = deps
            .notify_tx
            .send(NotifyMessage::LineDisconnected {
                device_name: device.name.clone(),
                line_count: lines_over_threshold.len(),
                details: detail,
            })
            .await;

        let summary = relogin::relogin_selected_disconnected(
            device,
            Some(&lines_over_threshold),
            deps.device_client,
            deps.srun,
            deps.mongo,
            relogin::ReloginTrigger::AutoDisconnect,
        )
        .await;

        state.counters.retain(|(device_ip, line), _| {
            device_ip != &device.ip || !lines_over_threshold.contains(line)
        });

        let _ = deps
            .notify_tx
            .send(NotifyMessage::ReloginComplete { summary })
            .await;
    }
}

/// Handles a failed `get_pppoe_status` call. Sends a `DeviceUnreachable`
/// notification only on the first failure after a reachable state — subsequent
/// consecutive failures are logged but suppressed to avoid spam.
async fn handle_poll_failure(
    device: &DeviceConfig,
    error: String,
    state: &mut PollState,
    notify_tx: &mpsc::Sender<NotifyMessage>,
) {
    // A failed poll interrupts a sequence of observed disconnections.
    state.reset_device_counters(&device.ip);

    let already_down = matches!(
        state.alert_states.get(&device.ip),
        Some(DeviceAlertState::Unreachable { .. })
    );

    if already_down {
        tracing::warn!(
            device = %device.name,
            error = %error,
            "获取设备状态失败 (持续不可达)"
        );
        return;
    }

    tracing::error!(device = %device.name, error = %error, "获取设备状态失败");
    state.alert_states.insert(
        device.ip.clone(),
        DeviceAlertState::Unreachable {
            since: Instant::now(),
        },
    );
    let _ = notify_tx
        .send(NotifyMessage::DeviceUnreachable {
            device_name: device.name.clone(),
            error,
        })
        .await;
}

async fn poll_hardware_status(
    device: &DeviceConfig,
    device_client: &DeviceClient,
    mongo: &MongoStore,
) {
    match device_client.get_hardware_status(&device.ip).await {
        Ok(hw) => {
            let hw_doc = HardwareStatusDoc {
                device_ip: device.ip.clone(),
                device_name: device.name.clone(),
                timestamp: DateTime::now(),
                nowtime: hw.nowtime,
                cpu: hw.cpu,
                mem: hw.mem,
                disk: hw.disk,
                io: hw.io,
            };
            if let Err(e) = mongo.insert_hw_status(hw_doc).await {
                tracing::error!(device = %device.name, error = %e, "保存硬件状态到 MongoDB 失败");
            }
        }
        Err(e) => {
            tracing::warn!(device = %device.name, error = %e, "获取硬件状态失败");
        }
    }
}

pub async fn run_poller(
    config: Arc<Config>,
    device_client: Arc<DeviceClient>,
    srun: Arc<SrunClient>,
    mongo: Arc<MongoStore>,
    notify_tx: mpsc::Sender<NotifyMessage>,
    cancel: CancellationToken,
) {
    let interval = std::time::Duration::from_secs(config.monitor.poll_interval_secs);
    let deps = PollDeps {
        device_client: &device_client,
        srun: &srun,
        mongo: &mongo,
        notify_tx: &notify_tx,
        threshold: config.monitor.disconnect_threshold,
    };
    tracing::info!(
        interval_secs = config.monitor.poll_interval_secs,
        disconnect_threshold = deps.threshold,
        "状态轮询启动"
    );

    let mut state = PollState::new();

    loop {
        tokio::select! {
            _ = cancel.cancelled() => {
                tracing::info!("状态轮询已停止");
                break;
            }
            _ = tokio::time::sleep(interval) => {}
        }

        for device in &config.devices {
            poll_network_status(device, &deps, &mut state).await;
            poll_hardware_status(device, &device_client, &mongo).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::PollState;
    use crate::api::types::DialStatus;

    fn line(tag: &str, status: &str, macaddr: &str) -> DialStatus {
        DialStatus {
            tag: tag.to_string(),
            status: status.to_string(),
            macaddr: macaddr.to_string(),
            ..DialStatus::default()
        }
    }

    #[test]
    fn missing_lines_clear_disconnect_history() {
        let mut state = PollState::new();
        let key = ("192.0.2.1".to_string(), "wan1".to_string());
        state.update_disconnect_counters(
            "192.0.2.1",
            &[line("wan1", "disconnected", "00:00:00:00:00:01")],
        );
        assert_eq!(state.counters.get(&key), Some(&1));

        state.update_disconnect_counters("192.0.2.1", &[]);
        assert!(!state.counters.contains_key(&key));
    }

    #[test]
    fn counters_saturate_and_reset_one_device_at_a_time() {
        let mut state = PollState::new();
        let first = ("192.0.2.1".to_string(), "wan1".to_string());
        let second = ("192.0.2.2".to_string(), "wan1".to_string());
        state.counters.insert(first.clone(), u32::MAX);
        state.counters.insert(second.clone(), 1);

        state.update_disconnect_counters(
            "192.0.2.1",
            &[line("wan1", "disconnected", "00:00:00:00:00:01")],
        );
        assert_eq!(state.counters.get(&first), Some(&u32::MAX));

        state.reset_device_counters("192.0.2.1");
        assert!(!state.counters.contains_key(&first));
        assert_eq!(state.counters.get(&second), Some(&1));
    }
}
