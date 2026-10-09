use bson::DateTime;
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

#[derive(Debug, Serialize, Deserialize)]
pub struct DialStatusDoc {
    pub tag: String,
    pub status: String,
    pub username: String,
    pub ipaddr: String,
    pub macaddr: String,
    pub nic: String,
    pub lineid: i32,
    pub downspeed: i64,
    pub upspeed: i64,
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
    use super::PppoeStatusDoc;
    use crate::api::types::PppoeStatusResponse;
    use crate::config::DeviceConfig;

    #[test]
    fn status_docs_store_a_stable_key_for_every_line() {
        let device = DeviceConfig {
            name: "test-device".to_string(),
            ip: "192.0.2.1".to_string(),
            dry: true,
            userinfo_path: None,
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
        assert_eq!(doc.multidial[0].downspeed, 10);
        // Firmware without line tags falls back to the line id.
        assert_eq!(doc.multidial[1].tag, "line2");
        assert_eq!(doc.multidial[1].macaddr, "00:00:00:00:00:02");
    }
}
