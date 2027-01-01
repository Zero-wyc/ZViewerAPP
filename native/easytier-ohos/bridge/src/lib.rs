use easytier::instance::factory::{create_native_instance, NativeCoreInstance};
use easytier_core::config::toml::{ConfigLoader, TomlConfig};
use serde_json::json;
use std::{
    net::Ipv4Addr,
    panic::catch_unwind,
    sync::{Arc, Mutex},
};

struct Active {
    instance: Arc<NativeCoreInstance>,
    port: u16,
}

static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);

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
    let [forward] = cfg.get_port_forwards().as_slice() else { return None };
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

fn run(op: u32, input: &str) -> Result<String, &'static str> {
    if op == 1 { return Ok(easytier::VERSION.to_string()); }
    let mut active = ACTIVE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|_| "RUNTIME_FAILED")?;
    match op {
        2 => (),
        3 => {
            if active.is_some() { return Err("ALREADY_STARTED"); }
            let (config, port) = validate(input).ok_or("INVALID_CONFIG")?;
            let instance = create_native_instance(config).map_err(|_| "INIT_FAILED")?;
            if runtime.block_on(instance.start()).is_err() {
                runtime.block_on(instance.stop());
                return Err("START_FAILED");
            }
            *active = Some(Active { instance, port });
        }
        4 => {
            if let Some(active_instance) = active.as_ref() { runtime.block_on(active_instance.instance.stop()); }
            *active = None;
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
