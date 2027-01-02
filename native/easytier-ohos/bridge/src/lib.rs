use easytier::instance::factory::{create_native_instance, NativeCoreInstance};
use easytier_core::config::toml::{ConfigLoader, TomlConfig};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    net::{Ipv4Addr, TcpListener},
    panic::catch_unwind,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

struct Active {
    instance: Arc<NativeCoreInstance>,
    port: u16,
}

static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);

fn escape_toml(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 || (c as u32) == 0x7f => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

pub fn normalize_network_name(value: &str) -> String {
    value.trim().to_lowercase()
}

pub fn normalize_network_secret(value: &str) -> String {
    value.trim().to_string()
}

pub fn normalize_peer(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("tcp://{trimmed}")
    };
    let (scheme_raw, rest) = candidate.split_once("://")?;
    let scheme = scheme_raw.to_ascii_lowercase();
    if !matches!(scheme.as_str(), "tcp" | "udp" | "ws" | "wss") {
        return None;
    }
    if rest.contains('/') || rest.chars().any(char::is_whitespace) {
        return None;
    }
    let (host, port_str) = if rest.starts_with('[') {
        let close = rest.find(']')?;
        let host_part = &rest[..=close];
        let after = &rest[close + 1..];
        let port_part = after.strip_prefix(':')?;
        if host_part.len() <= 2 {
            return None;
        }
        (host_part, port_part)
    } else {
        let (h, p) = rest.rsplit_once(':')?;
        if h.is_empty() || h.contains(':') {
            return None;
        }
        (h, p)
    };
    if port_str.is_empty() || port_str.len() > 5 || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let port: u16 = port_str.parse().ok()?;
    if port == 0 {
        return None;
    }
    Some(format!("{scheme}://{host}:{port}"))
}

pub fn filter_peers(values: &[String], limit: usize) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for value in values {
        if let Some(peer) = normalize_peer(value) {
            if seen.insert(peer.clone()) {
                out.push(peer);
                if out.len() >= limit {
                    break;
                }
            }
        }
    }
    out
}

fn pick_forward_port() -> Option<u16> {
    for port in 19333..=19400 {
        if TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok() {
            return Some(port);
        }
    }
    None
}

fn pick_listen_port(preferred: Option<u16>) -> u16 {
    if let Some(port) = preferred.filter(|&p| p > 0) {
        if TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).is_ok() {
            return port;
        }
    }
    for port in 11010..=11040 {
        if TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).is_ok() {
            return port;
        }
    }
    TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0))
        .ok()
        .and_then(|l| l.local_addr().ok())
        .map(|a| a.port())
        .unwrap_or(11010)
}

fn generate_instance_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(1);
    let pid = std::process::id() as u128;
    let hi = ((nanos ^ (pid << 64)) >> 64) as u64;
    let lo = (nanos as u64).wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    format!(
        "{:08x}-{:04x}-4{:03x}-{:04x}-{:012x}",
        (hi >> 32) as u32,
        ((hi >> 16) & 0xffff) as u16,
        (hi & 0x0fff) as u16,
        ((lo >> 48) & 0x3fff) as u16 | 0x8000,
        lo & 0x0000_ffff_ffff_ffff
    )
}

pub fn build_mesh_toml_from_fields(
    instance_id: &str,
    hostname: &str,
    network_name: &str,
    network_secret: &str,
    peers: &[String],
    host_virtual_ip: &str,
    host_port: u16,
    listen_port: u16,
    forward_port: u16,
) -> Option<String> {
    let name = normalize_network_name(network_name);
    let secret = normalize_network_secret(network_secret);
    let filtered = filter_peers(peers, 32);
    let dst_ip: Ipv4Addr = host_virtual_ip.trim().parse().ok()?;
    if name.is_empty()
        || secret.is_empty()
        || filtered.is_empty()
        || host_port == 0
        || dst_ip.is_loopback()
        || dst_ip.is_unspecified()
        || !(19333..=19400).contains(&forward_port)
        || listen_port == 0
    {
        return None;
    }
    let mut cfg = String::with_capacity(512);
    cfg.push_str(&format!("instance_id = {}\n", escape_toml(instance_id)));
    cfg.push_str(&format!("hostname = {}\n", escape_toml(hostname)));
    cfg.push_str("dhcp = true\n");
    cfg.push_str("listeners = [\n");
    cfg.push_str(&format!("    {},\n", escape_toml(&format!("tcp://0.0.0.0:{listen_port}"))));
    cfg.push_str(&format!("    {},\n", escape_toml(&format!("udp://0.0.0.0:{listen_port}"))));
    cfg.push_str("]\n\n[network_identity]\n");
    cfg.push_str(&format!("network_name = {}\n", escape_toml(&name)));
    cfg.push_str(&format!("network_secret = {}\n", escape_toml(&secret)));
    for peer in filtered {
        cfg.push_str("\n[[peer]]\n");
        cfg.push_str(&format!("uri = {}\n", escape_toml(&peer)));
    }
    cfg.push_str("\n[[port_forward]]\nproto = \"tcp\"\n");
    cfg.push_str(&format!("bind_addr = {}\n", escape_toml(&format!("127.0.0.1:{forward_port}"))));
    cfg.push_str(&format!("dst_addr = {}\n", escape_toml(&format!("{dst_ip}:{host_port}"))));
    for chain_type in [1, 3] {
        cfg.push_str("\n[[acl.acl_v1.chains]]\n");
        cfg.push_str(&format!("name = {}\n", escape_toml(&format!("mobile-private-{chain_type}"))));
        cfg.push_str(&format!("chain_type = {chain_type}\n"));
        cfg.push_str("enabled = true\ndefault_action = 2\nrules = []\n");
    }
    cfg.push_str("\n[flags]\nno_tun = true\nbind_device = false\n");
    Some(cfg)
}

fn build_toml_from_json(input: &str) -> Result<String, &'static str> {
    let val: Value = serde_json::from_str(input).map_err(|_| "INVALID_CONFIG")?;
    let network_name = val.get("networkName").and_then(Value::as_str).ok_or("INVALID_CONFIG")?;
    let network_secret = val.get("networkSecret").and_then(Value::as_str).ok_or("INVALID_CONFIG")?;
    let host_virtual_ip = val.get("hostVirtualIP").and_then(Value::as_str).ok_or("INVALID_CONFIG")?;
    let host_port = val
        .get("hostPort")
        .and_then(Value::as_u64)
        .and_then(|p| u16::try_from(p).ok())
        .ok_or("INVALID_CONFIG")?;
    let peers: Vec<String> = val
        .get("peers")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let preferred_listen = val
        .get("listenPort")
        .and_then(Value::as_u64)
        .and_then(|p| u16::try_from(p).ok());
    let hostname = val
        .get("hostname")
        .and_then(Value::as_str)
        .filter(|h| !h.trim().is_empty())
        .unwrap_or("zviewer-ios");
    let forward_port = pick_forward_port().ok_or("NO_PORT_AVAILABLE")?;
    let listen_port = pick_listen_port(preferred_listen);
    let instance_id = generate_instance_id();
    build_mesh_toml_from_fields(
        &instance_id,
        hostname,
        network_name,
        network_secret,
        &peers,
        host_virtual_ip,
        host_port,
        listen_port,
        forward_port,
    )
    .ok_or("INVALID_CONFIG")
}

fn validate(input: &str) -> Option<(TomlConfig, u16)> {
    let doc = toml::from_str::<toml::Table>(input).ok()?;
    let allowed = [
        "hostname", "instance_id", "dhcp", "listeners", "network_identity", "peer",
        "port_forward", "acl", "flags", "stun_servers", "stun_servers_v6", "tcp_stun_servers",
    ];
    if !doc.keys().all(|key| allowed.contains(&key.as_str())) {
        return None;
    }
    let identity = doc.get("network_identity")?.as_table()?;
    for key in ["network_secret", "network_name"] {
        if identity.get(key)?.as_str()?.trim().is_empty() {
            return None;
        }
    }
    let cfg = TomlConfig::new_from_str(input).ok()?;
    let flags = cfg.get_flags();
    if !flags.no_tun || flags.bind_device || !cfg.get_dhcp() || !flags.enable_encryption {
        return None;
    }
    let peers = cfg.get_peers();
    if peers.is_empty()
        || peers.len() > 32
        || !peers.iter().all(|peer| {
            matches!(peer.uri.scheme(), "udp" | "tcp" | "ws" | "wss") && peer.uri.host().is_some()
        })
    {
        return None;
    }
    if !cfg.get_listener_uris().iter().all(|uri| matches!(uri.scheme(), "tcp" | "udp")) {
        return None;
    }
    let port_forwards = cfg.get_port_forwards();
    let [forward] = port_forwards.as_slice() else { return None };
    let rule = &forward.rule;
    if rule.proto != "tcp"
        || rule.bind_addr.ip() != Ipv4Addr::LOCALHOST
        || !(19333..=19400).contains(&rule.bind_addr.port())
        || !rule.dst_addr.is_ipv4()
        || rule.dst_addr.port() == 0
        || rule.dst_addr.ip().is_loopback()
        || rule.dst_addr.ip().is_unspecified()
    {
        return None;
    }
    let chains = cfg.get_acl()?.acl_v1?.chains;
    if chains.len() != 2
        || ![1, 3].iter().all(|ty| {
            chains.iter().any(|chain| {
                chain.chain_type == *ty && chain.enabled && chain.rules.is_empty() && chain.default_action == 2
            })
        })
    {
        return None;
    }
    Some((cfg, rule.bind_addr.port()))
}

fn start_validated(active: &mut Option<Active>, runtime: &tokio::runtime::Runtime, toml_text: &str) -> Result<(), &'static str> {
    if active.is_some() {
        return Err("ALREADY_STARTED");
    }
    let (config, port) = validate(toml_text).ok_or("INVALID_CONFIG")?;
    let instance = create_native_instance(config).map_err(|_| "INIT_FAILED")?;
    if runtime.block_on(instance.start()).is_err() {
        runtime.block_on(instance.stop());
        return Err("START_FAILED");
    }
    *active = Some(Active { instance, port });
    Ok(())
}

fn run(op: u32, input: &str) -> Result<String, &'static str> {
    if op == 1 { return Ok(easytier::VERSION.to_string()); }
    let mut active = ACTIVE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|_| "RUNTIME_FAILED")?;
    match op {
        2 => (),
        3 => start_validated(&mut active, &runtime, input)?,
        4 => {
            if let Some(active_instance) = active.as_ref() { runtime.block_on(active_instance.instance.stop()); }
            *active = None;
        }
        5 => {
            let toml_text = build_toml_from_json(input)?;
            start_validated(&mut active, &runtime, &toml_text)?;
        }
        _ => return Err("BAD_OPERATION"),
    }
    let (state, port, ip) = if let Some(active_instance) = active.as_ref() {
        let ip = runtime.block_on(active_instance.instance.node_snapshot()).ipv4_addr
            .map(|value| value.address().to_string()).unwrap_or_default();
        let state = if !active_instance.instance.is_ready() { "error" } else if ip.is_empty() { "starting" } else { "running" };
        (state, active_instance.port, ip)
    } else { ("stopped", 0, String::new()) };
    Ok(json!({"state":state,"available":true,"forwardPort":port,"virtualIp":ip,"message":"","pid":0}).to_string())
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zvmesh_run(op: u32, data: *const u8, n: usize, out: *mut u8, cap: usize) -> i32 {
    if data.is_null() || out.is_null() || cap == 0 || n > 65536 { return 0; }
    let result = catch_unwind(|| {
        let bytes = unsafe { std::slice::from_raw_parts(data, n) };
        run(op, std::str::from_utf8(bytes).map_err(|_| "INVALID_CONFIG")?)
    }).unwrap_or(Err("NATIVE_FAILURE"));
    let (success, text) = match result { Ok(text) => (1, text), Err(message) => (0, message.to_owned()) };
    if text.len() >= cap { return 0; }
    unsafe {
        std::ptr::copy_nonoverlapping(text.as_ptr(), out, text.len());
        *out.add(text.len()) = 0;
    }
    success
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peer_filter_accepts_ipv6_and_drops_invalid() {
        assert_eq!(normalize_peer(" tcp://[::1]:11010 ").as_deref(), Some("tcp://[::1]:11010"));
        assert_eq!(normalize_peer("203.0.113.10:11010").as_deref(), Some("tcp://203.0.113.10:11010"));
        assert_eq!(normalize_peer("tcp://bad host:11010"), None);
        let list: Vec<String> = vec![
            "tcp://[::1]:11010",
            "not-a-peer",
            "tcp://203.0.113.10:11010",
            "tcp://203.0.113.10:11010",
            "tcp://bad host:11010",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        assert_eq!(
            filter_peers(&list, 32),
            vec!["tcp://[::1]:11010".to_string(), "tcp://203.0.113.10:11010".to_string()]
        );
    }

    #[test]
    fn identity_normalization_matches_mobile_policy() {
        assert_eq!(normalize_network_name("  My Mesh  "), "my mesh");
        assert_eq!(normalize_network_secret("  secret with spaces  "), "secret with spaces");
    }

    #[test]
    fn generated_toml_passes_security_validator() {
        let peers = vec!["tcp://[::1]:11010".to_string(), "invalid peer".to_string()];
        let toml = build_mesh_toml_from_fields(
            "12345678-1234-4123-8123-123456789abc",
            "zviewer-ios",
            "  My Mesh  ",
            "  secret  ",
            &peers,
            "10.126.126.1",
            3333,
            11010,
            19333,
        )
        .expect("valid mesh toml");
        assert!(toml.contains("network_name = \"my mesh\""));
        assert!(toml.contains("network_secret = \"secret\""));
        assert!(toml.contains("uri = \"tcp://[::1]:11010\""));
        assert!(!toml.contains("invalid peer"));
        assert!(toml.contains("bind_addr = \"127.0.0.1:19333\""));
        let (_cfg, port) = validate(&toml).expect("generated toml must pass validator");
        assert_eq!(port, 19333);
    }
}
