use mongodb::bson::DateTime;
use serde::{Deserialize, Serialize};

use crate::api::types::{
    CpuInfo, DialStatus, DiskData, HardwareStatusResponse, MemInfo, PppoeStatusResponse,
    SrunLoginData,
};
use crate::config::DeviceConfig;

#[derive(Debug, Serialize, Deserialize)]
pub struct PppoeStatusDoc {
    pub device_ip: String,
    pub device_name: String,
    /// The device's monitor-only setting, so the dashboard can show it.
    #[serde(default)]
    pub dry: bool,
    pub timestamp: DateTime,
    pub connectedline: i32,
    pub totalline: i32,
    pub multidial: Vec<DialStatusDoc>,
}

impl PppoeStatusDoc {
    pub fn new(device: &DeviceConfig, status: &PppoeStatusResponse) -> Self {
        Self {
            device_ip: device.ip.clone(),
            device_name: device.name.clone(),
            dry: device.dry,
            timestamp: DateTime::now(),
            connectedline: status.connectedline,
            totalline: status.totalline,
            multidial: status.multidial.iter().map(DialStatusDoc::from).collect(),
        }
    }
}

/// A configured device, as the daemon last started with it. Disabled devices
/// write no status samples, so the dashboard lists devices from here too.
#[derive(Debug, Serialize, Deserialize)]
pub struct DeviceDoc {
    pub device_ip: String,
    pub device_name: String,
    pub dry: bool,
    pub disable: bool,
    pub updated_at: DateTime,
}

impl DeviceDoc {
    pub fn new(device: &DeviceConfig) -> Self {
        Self {
            device_ip: device.ip.clone(),
            device_name: device.name.clone(),
            dry: device.dry,
            disable: device.disable,
            updated_at: DateTime::now(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DialStatusDoc {
    pub tag: String,
    pub status: String,
    pub username: String,
    pub ipaddr: String,
    pub macaddr: String,
    pub nic: String,
    pub lineid: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub downspeed: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upspeed: Option<i64>,
    pub errcode: i32,
    pub errmsg: String,
    pub proto: String,
}

impl From<&DialStatus> for DialStatusDoc {
    fn from(line: &DialStatus) -> Self {
        Self {
            tag: line.line_key(),
            status: line.status.clone(),
            username: line.username.clone(),
            ipaddr: line.ipaddr.clone(),
            macaddr: line.macaddr.clone(),
            nic: line.nic.clone(),
            lineid: line.lineid,
            downspeed: line.downspeed,
            upspeed: line.upspeed,
            errcode: line.errcode,
            errmsg: line.errmsg.clone(),
            proto: line.proto.clone(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ReloginEventDoc {
    pub device_ip: String,
    pub device_name: String,
    pub macaddr: String,
    pub lineid: i32,
    pub tag: String,
    /// "auto_disconnect" | "daily_schedule" | "manual"
    pub trigger: String,
    /// Per-line cause for automatic fault recovery. Older events have no cause.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub success: bool,
    pub error_msg: Option<String>,
    pub login_data: Option<SrunLoginData>,
    pub timestamp: DateTime,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct HardwareStatusDoc {
    pub device_ip: String,
    pub device_name: String,
    pub timestamp: DateTime,
    pub nowtime: i64,
    pub cpu: Vec<CpuInfo>,
    pub mem: Vec<MemInfo>,
    pub disk: Option<DiskData>,
    pub io: Vec<serde_json::Value>,
}

impl HardwareStatusDoc {
    pub fn new(device: &DeviceConfig, hardware: HardwareStatusResponse) -> Self {
        Self {
            device_ip: device.ip.clone(),
            device_name: device.name.clone(),
            timestamp: DateTime::now(),
            nowtime: hardware.nowtime,
            cpu: hardware.cpu,
            mem: hardware.mem,
            disk: hardware.disk,
            io: hardware.io,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{DeviceDoc, PppoeStatusDoc};
    use crate::api::types::PppoeStatusResponse;
    use crate::config::DeviceConfig;
    use crate::test_support::test_device;

    #[test]
    fn device_docs_use_the_field_names_the_dashboard_reads() {
        let device = DeviceConfig {
            disable: true,
            userinfo_path: Some("/etc/srun/line.json".to_string()),
            ..test_device("test-device", "192.0.2.1")
        };

        let doc = mongodb::bson::to_document(&DeviceDoc::new(&device)).unwrap();

        let fields: Vec<_> = doc.keys().map(String::as_str).collect();
        assert_eq!(
            fields,
            ["device_ip", "device_name", "dry", "disable", "updated_at"]
        );
        assert_eq!(doc.get_str("device_ip").unwrap(), "192.0.2.1");
        assert_eq!(doc.get_str("device_name").unwrap(), "test-device");
        assert!(!doc.get_bool("dry").unwrap());
        assert!(doc.get_bool("disable").unwrap());
        assert!(doc.get_datetime("updated_at").is_ok());
    }

    #[test]
    fn status_docs_store_a_stable_key_for_every_line() {
        let device = DeviceConfig {
            dry: true,
            ..test_device("test-device", "192.0.2.1")
        };
        let status: PppoeStatusResponse = serde_json::from_str(
            r#"{"totalline":2,"connectedline":1,"multidial":[
                {"tag":"wan1","status":"connected","downspeed":10,"upspeed":5},
                {"lineid":2,"status":"disconnected","macaddr":"00:00:00:00:00:02"}
            ]}"#,
        )
        .unwrap();

        let doc = PppoeStatusDoc::new(&device, &status);

        assert_eq!(doc.device_ip, "192.0.2.1");
        assert_eq!(doc.device_name, "test-device");
        assert!(doc.dry);
        assert_eq!((doc.connectedline, doc.totalline), (1, 2));
        assert_eq!(doc.multidial[0].tag, "wan1");
        assert_eq!(doc.multidial[0].downspeed, Some(10));
        // Firmware without line tags falls back to the line id.
        assert_eq!(doc.multidial[1].tag, "line2");
        assert_eq!(doc.multidial[1].macaddr, "00:00:00:00:00:02");
    }

    #[test]
    fn per_direction_rate_samples_distinguish_absence_from_zero() {
        let status: PppoeStatusResponse =
            serde_json::from_str(r#"{"multidial":[{"upspeed":0},{"downspeed":0,"upspeed":null}]}"#)
                .unwrap();
        let doc = PppoeStatusDoc::new(&test_device("test", "192.0.2.1"), &status);
        let first = mongodb::bson::to_document(&doc.multidial[0]).unwrap();
        let second = mongodb::bson::to_document(&doc.multidial[1]).unwrap();
        assert_eq!(first.get_i64("upspeed").unwrap(), 0);
        assert!(!first.contains_key("downspeed"));
        assert_eq!(second.get_i64("downspeed").unwrap(), 0);
        assert!(!second.contains_key("upspeed"));
    }
}
