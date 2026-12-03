use std::collections::HashMap;
use std::env;
use std::ffi::c_void;
use std::fs;
use std::mem::size_of;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpStream, UdpSocket};
use std::path::PathBuf;
use std::ptr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
#[link(name = "iphlpapi")]
extern "system" {
    fn IcmpCreateFile() -> isize;
    fn IcmpCloseHandle(icmp_handle: isize) -> i32;
    fn IcmpSendEcho(
        icmp_handle: isize,
        destination_address: u32,
        request_data: *const c_void,
        request_size: u16,
        request_options: *const c_void,
        reply_buffer: *mut c_void,
        reply_size: u32,
        timeout: u32,
    ) -> u32;
    fn SendARP(dest_ip: u32, src_ip: u32, mac_addr: *mut u8, phy_addr_len: *mut u32) -> u32;
    fn GetIpAddrTable(ip_addr_table: *mut u8, size: *mut u32, order: i32) -> u32;
}

#[cfg(windows)]
#[link(name = "dnsapi")]
extern "system" {
    fn DnsQueryConfig(
        config: u32,
        flag: u32,
        adapter_name: *const u16,
        reserved: *const c_void,
        buffer: *mut u8,
        buffer_length: *mut u32,
    ) -> i32;
}

#[cfg(windows)]
#[link(name = "ws2_32")]
extern "system" {
    fn WSAStartup(version_requested: u16, wsa_data: *mut u8) -> i32;
    fn WSACleanup() -> i32;
}

#[cfg(windows)]
#[link(name = "comdlg32")]
extern "system" {
    fn GetSaveFileNameW(lpofn: *mut OpenFileNameW) -> i32;
}

#[cfg(windows)]
#[repr(C)]
struct OpenFileNameW {
    l_struct_size: u32,
    hwnd_owner: isize,
    h_instance: isize,
    lpstr_filter: *const u16,
    lpstr_custom_filter: *mut u16,
    n_max_custom_filter: u32,
    n_filter_index: u32,
    lpstr_file: *mut u16,
    n_max_file: u32,
    lpstr_file_title: *mut u16,
    n_max_file_title: u32,
    lpstr_initial_dir: *const u16,
    lpstr_title: *const u16,
    flags: u32,
    n_file_offset: u16,
    n_file_extension: u16,
    lpstr_def_ext: *const u16,
    l_cust_data: isize,
    lpfn_hook: isize,
    lp_template_name: *const u16,
    pv_reserved: *mut c_void,
    dw_reserved: u32,
    flags_ex: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct MibIpAddrRow {
    dw_addr: u32,
    dw_index: u32,
    dw_mask: u32,
    dw_bcast_addr: u32,
    dw_reasm_size: u32,
    unused1: u16,
    w_type: u16,
}

#[derive(Clone)]
struct PortInfo {
    port: u16,
    service: &'static str,
}

struct HostResult {
    ip: Ipv4Addr,
    alive: bool,
    rtt_ms: Option<u32>,
    hostname: Option<String>,
    netbios_name: Option<String>,
    mac: Option<String>,
    open_ports: Vec<PortInfo>,
}

struct HostMeta {
    hostname: Option<String>,
    netbios_name: Option<String>,
    mac: Option<String>,
}

#[derive(Clone, Copy)]
enum EnrichKind {
    Mac,
    Netbios,
    Dns,
}

#[cfg(windows)]
struct IcmpHandle {
    handle: isize,
}

#[cfg(windows)]
impl IcmpHandle {
    fn open() -> Option<Self> {
        let handle = unsafe { IcmpCreateFile() };
        if handle == -1 || handle == 0 {
            None
        } else {
            Some(Self { handle })
        }
    }
}

#[cfg(windows)]
impl Drop for IcmpHandle {
    fn drop(&mut self) {
        unsafe {
            IcmpCloseHandle(self.handle);
        }
    }
}

fn service_name(port: u16) -> &'static str {
    match port {
        21 => "FTP",
        22 => "SSH",
        23 => "Telnet",
        25 => "SMTP",
        53 => "DNS",
        80 => "HTTP",
        110 => "POP3",
        135 => "RPC",
        139 => "NetBIOS",
        143 => "IMAP",
        389 => "LDAP",
        443 => "HTTPS",
        445 => "SMB",
        636 => "LDAPS",
        1433 => "MSSQL",
        3306 => "MySQL",
        3389 => "RDP",
        5432 => "PostgreSQL",
        5900 => "VNC",
        5985 => "WinRM",
        8080 => "HTTP-Alt",
        8443 => "HTTPS-Alt",
        9100 => "Print",
        _ => "TCP",
    }
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn parse_pick_save_csv_arg(args: &[String]) -> Option<Option<String>> {
    for (idx, arg) in args.iter().enumerate().skip(1) {
        if arg == "--pick-save-csv" {
            let default_name = args
                .get(idx + 1)
                .map(|s| s.trim())
                .filter(|s| !s.is_empty() && !s.starts_with("--"))
                .map(ToOwned::to_owned);
            return Some(default_name);
        }
        if let Some(val) = arg.strip_prefix("--pick-save-csv=") {
            let trimmed = val.trim();
            let default_name = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_owned())
            };
            return Some(default_name);
        }
    }
    None
}

fn prepare_save_file_buffer(default_name: Option<&str>) -> Vec<u16> {
    let name = default_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("ip-scan.csv");
    let mut buf = vec![0u16; 4096];
    let max_units = buf.len().saturating_sub(1);
    let mut encoded: Vec<u16> = name.encode_utf16().filter(|&u| u != 0).collect();
    if encoded.len() > max_units {
        encoded.truncate(max_units);
        if let Some(&last) = encoded.last() {
            if (0xD800..=0xDBFF).contains(&last) {
                encoded.pop();
            }
        }
    }
    buf[..encoded.len()].copy_from_slice(&encoded);
    buf
}

fn extract_utf16_z_string(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

fn format_pick_save_csv_json(path: Option<&str>) -> String {
    match path {
        Some(p) if !p.is_empty() => format!("{{\"path\":{}}}", json_escape(p)),
        _ => "{\"path\":null}".to_string(),
    }
}

#[cfg(windows)]
fn pick_save_csv_dialog(default_name: Option<&str>) -> Option<String> {
    const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
    const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
    const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;

    let filter: Vec<u16> = "CSV (*.csv)\0*.csv\0Все файлы (*.*)\0*.*\0\0"
        .encode_utf16()
        .collect();
    let def_ext: Vec<u16> = "csv\0".encode_utf16().collect();
    let title: Vec<u16> = "Сохранить результаты сканирования (CSV)\0"
        .encode_utf16()
        .collect();
    let mut file_buf = prepare_save_file_buffer(default_name);

    let mut ofn = OpenFileNameW {
        l_struct_size: size_of::<OpenFileNameW>() as u32,
        hwnd_owner: 0,
        h_instance: 0,
        lpstr_filter: filter.as_ptr(),
        lpstr_custom_filter: ptr::null_mut(),
        n_max_custom_filter: 0,
        n_filter_index: 1,
        lpstr_file: file_buf.as_mut_ptr(),
        n_max_file: file_buf.len() as u32,
        lpstr_file_title: ptr::null_mut(),
        n_max_file_title: 0,
        lpstr_initial_dir: ptr::null(),
        lpstr_title: title.as_ptr(),
        flags: OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR,
        n_file_offset: 0,
        n_file_extension: 0,
        lpstr_def_ext: def_ext.as_ptr(),
        l_cust_data: 0,
        lpfn_hook: 0,
        lp_template_name: ptr::null(),
        pv_reserved: ptr::null_mut(),
        dw_reserved: 0,
        flags_ex: 0,
    };

    let ok = unsafe { GetSaveFileNameW(&mut ofn) };
    if ok != 0 {
        let path = extract_utf16_z_string(&file_buf);
        if path.is_empty() {
            None
        } else {
            Some(path)
        }
    } else {
        None
    }
}

#[cfg(not(windows))]
fn pick_save_csv_dialog(_default_name: Option<&str>) -> Option<String> {
    None
}

#[cfg(windows)]
fn icmp_ping_with_handle(icmp: Option<&IcmpHandle>, ip: Ipv4Addr, timeout_ms: u32) -> Option<u32> {
    let owned_handle;
    let handle = match icmp {
        Some(h) => h.handle,
        None => {
            owned_handle = IcmpHandle::open()?;
            owned_handle.handle
        }
    };
    let addr = u32::from_ne_bytes(ip.octets());
    let req_data = b"TMAdminScan";
    let mut reply_buf = [0u64; 32]; // 256 bytes, u64-aligned
    let count = unsafe {
        IcmpSendEcho(
            handle,
            addr,
            req_data.as_ptr() as *const c_void,
            req_data.len() as u16,
            ptr::null(),
            reply_buf.as_mut_ptr() as *mut c_void,
            (reply_buf.len() * size_of::<u64>()) as u32,
            timeout_ms,
        )
    };
    if count > 0 {
        let bytes = unsafe { std::slice::from_raw_parts(reply_buf.as_ptr() as *const u8, 12) };
        let status = u32::from_ne_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
        let rtt = u32::from_ne_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
        if status == 0 {
            return Some(rtt);
        }
    }
    None
}

#[cfg(not(windows))]
fn icmp_ping_with_handle(_icmp: Option<&()>, _ip: Ipv4Addr, _timeout_ms: u32) -> Option<u32> {
    None
}

#[cfg(windows)]
fn arp_mac(ip: Ipv4Addr) -> Option<String> {
    let addr = u32::from_ne_bytes(ip.octets());
    let mut mac = [0u8; 6];
    let mut len: u32 = 6;
    let res = unsafe { SendARP(addr, 0, mac.as_mut_ptr(), &mut len) };
    if res == 0 && len == 6 {
        if mac.iter().all(|&b| b == 0) {
            return None;
        }
        return Some(format!(
            "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
            mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]
        ));
    }
    None
}

#[cfg(not(windows))]
fn arp_mac(_ip: Ipv4Addr) -> Option<String> {
    None
}

#[cfg(windows)]
fn get_local_subnet_masks() -> Vec<(u32, u32)> {
    let mut size: u32 = 0;
    unsafe {
        GetIpAddrTable(ptr::null_mut(), &mut size, 0);
    }
    if size == 0 {
        return Vec::new();
    }
    let mut buf = vec![0u8; size as usize];
    let rc = unsafe { GetIpAddrTable(buf.as_mut_ptr(), &mut size, 0) };
    if rc != 0 || buf.len() < 4 {
        return Vec::new();
    }
    let count = u32::from_ne_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
    let row_size = size_of::<MibIpAddrRow>();
    let mut subnets = Vec::new();
    for i in 0..count {
        let off = 4 + i * row_size;
        if off + row_size > buf.len() {
            break;
        }
        let row = unsafe { ptr::read_unaligned(buf.as_ptr().add(off) as *const MibIpAddrRow) };
        let ip = Ipv4Addr::from(row.dw_addr.to_ne_bytes());
        let mask = Ipv4Addr::from(row.dw_mask.to_ne_bytes());
        let oct = ip.octets();
        if oct[0] == 127 || (oct[0] == 169 && oct[1] == 254) || oct == [0, 0, 0, 0] {
            continue;
        }
        let ip_u32 = u32::from(ip);
        let mask_u32 = u32::from(mask);
        let prefix = mask_u32.count_ones();
        if prefix == 0 || prefix > 30 {
            continue;
        }
        let net_u32 = ip_u32 & mask_u32;
        if !subnets.contains(&(net_u32, mask_u32)) {
            subnets.push((net_u32, mask_u32));
        }
    }
    subnets
}

#[cfg(not(windows))]
fn get_local_subnet_masks() -> Vec<(u32, u32)> {
    Vec::new()
}

fn is_local_subnet(ip: Ipv4Addr, local_subnets: &[(u32, u32)]) -> bool {
    let ip_u32 = u32::from(ip);
    local_subnets
        .iter()
        .any(|&(net, mask)| (ip_u32 & mask) == net)
}

#[cfg(windows)]
fn get_local_subnets() -> Vec<String> {
    get_local_subnet_masks()
        .into_iter()
        .map(|(net_u32, mask_u32)| format!("{}/{}", Ipv4Addr::from(net_u32), mask_u32.count_ones()))
        .collect()
}

#[cfg(not(windows))]
fn get_local_subnets() -> Vec<String> {
    Vec::new()
}

#[cfg(windows)]
fn get_system_dns_servers() -> Vec<Ipv4Addr> {
    const DNS_CONFIG_DNS_SERVER_LIST: u32 = 6;
    let mut len: u32 = 0;
    unsafe {
        DnsQueryConfig(
            DNS_CONFIG_DNS_SERVER_LIST,
            0,
            ptr::null(),
            ptr::null(),
            ptr::null_mut(),
            &mut len,
        );
    }
    if len < 4 {
        return Vec::new();
    }
    let mut buf = vec![0u8; len as usize];
    let rc = unsafe {
        DnsQueryConfig(
            DNS_CONFIG_DNS_SERVER_LIST,
            0,
            ptr::null(),
            ptr::null(),
            buf.as_mut_ptr(),
            &mut len,
        )
    };
    if rc != 0 || buf.len() < 4 {
        return Vec::new();
    }
    let count = u32::from_ne_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
    let mut servers = Vec::new();
    for i in 0..count {
        let off = 4 + i * 4;
        if off + 4 > buf.len() {
            break;
        }
        let ip = Ipv4Addr::new(buf[off], buf[off + 1], buf[off + 2], buf[off + 3]);
        if !ip.is_unspecified() && !servers.contains(&ip) {
            servers.push(ip);
        }
    }
    servers
}

#[cfg(not(windows))]
fn get_system_dns_servers() -> Vec<Ipv4Addr> {
    Vec::new()
}

fn parse_hosts_content(content: &str) -> HashMap<Ipv4Addr, String> {
    let mut map = HashMap::new();
    for line in content.lines() {
        let clean = line.split('#').next().unwrap_or("").trim();
        if clean.is_empty() {
            continue;
        }
        let mut parts = clean.split_whitespace();
        let Some(ip_str) = parts.next() else {
            continue;
        };
        let Ok(ip) = ip_str.parse::<Ipv4Addr>() else {
            continue;
        };
        if let Some(host) = parts.next() {
            if !host.is_empty() {
                map.entry(ip).or_insert_with(|| host.to_string());
            }
        }
    }
    map.entry(Ipv4Addr::LOCALHOST)
        .or_insert_with(|| "localhost".to_string());
    map
}

fn load_hosts_map() -> HashMap<Ipv4Addr, String> {
    let hosts_path = env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join(r"System32\drivers\etc\hosts");
    match fs::read_to_string(hosts_path) {
        Ok(content) => parse_hosts_content(&content),
        Err(_) => {
            let mut map = HashMap::new();
            map.insert(Ipv4Addr::LOCALHOST, "localhost".to_string());
            map
        }
    }
}

fn build_ptr_query(ip: Ipv4Addr, txid: u16) -> Vec<u8> {
    let oct = ip.octets();
    let mut pkt = Vec::with_capacity(64);
    pkt.extend_from_slice(&txid.to_be_bytes());
    pkt.extend_from_slice(&[0x01, 0x00]); // standard recursive query
    pkt.extend_from_slice(&[0x00, 0x01]); // QDCOUNT = 1
    pkt.extend_from_slice(&[0x00, 0x00]); // ANCOUNT = 0
    pkt.extend_from_slice(&[0x00, 0x00]); // NSCOUNT = 0
    pkt.extend_from_slice(&[0x00, 0x00]); // ARCOUNT = 0

    let labels = [
        oct[3].to_string(),
        oct[2].to_string(),
        oct[1].to_string(),
        oct[0].to_string(),
        "in-addr".to_string(),
        "arpa".to_string(),
    ];
    for label in &labels {
        let bytes = label.as_bytes();
        pkt.push(bytes.len() as u8);
        pkt.extend_from_slice(bytes);
    }
    pkt.push(0x00); // root label
    pkt.extend_from_slice(&[0x00, 0x0C]); // QTYPE = PTR (12)
    pkt.extend_from_slice(&[0x00, 0x01]); // QCLASS = IN (1)
    pkt
}

fn read_dns_name(packet: &[u8], start_pos: usize) -> Option<(String, usize)> {
    let mut pos = start_pos;
    let mut end_pos = start_pos;
    let mut jumped = false;
    let mut jumps = 0u8;
    let mut name = String::new();

    loop {
        if pos >= packet.len() {
            return None;
        }
        let len_byte = packet[pos];
        if len_byte == 0 {
            if !jumped {
                end_pos = pos + 1;
            }
            return Some((name, end_pos));
        }
        if (len_byte & 0xC0) == 0xC0 {
            if pos + 1 >= packet.len() {
                return None;
            }
            let ptr_offset = (((len_byte & 0x3F) as usize) << 8) | (packet[pos + 1] as usize);
            if !jumped {
                end_pos = pos + 2;
                jumped = true;
            }
            jumps += 1;
            if jumps > 16 || ptr_offset >= packet.len() {
                return None;
            }
            pos = ptr_offset;
        } else if (len_byte & 0xC0) == 0 {
            let label_len = len_byte as usize;
            let next_pos = pos + 1 + label_len;
            if next_pos > packet.len() {
                return None;
            }
            if !name.is_empty() {
                name.push('.');
            }
            name.push_str(&String::from_utf8_lossy(&packet[pos + 1..next_pos]));
            pos = next_pos;
        } else {
            return None;
        }
    }
}

fn parse_ptr_response(packet: &[u8], expected_txid: u16) -> Option<(u8, Option<String>)> {
    if packet.len() < 12 {
        return None;
    }
    let txid = u16::from_be_bytes([packet[0], packet[1]]);
    if txid != expected_txid {
        return None;
    }
    let flags = u16::from_be_bytes([packet[2], packet[3]]);
    if (flags & 0x8000) == 0 {
        return None;
    }
    let rcode = (flags & 0x000F) as u8;
    let qdcount = u16::from_be_bytes([packet[4], packet[5]]) as usize;
    let ancount = u16::from_be_bytes([packet[6], packet[7]]) as usize;
    if rcode != 0 || ancount == 0 {
        return Some((rcode, None));
    }

    let mut offset = 12;
    for _ in 0..qdcount {
        let (_, next_offset) = read_dns_name(packet, offset)?;
        offset = next_offset + 4; // QTYPE + QCLASS
        if offset > packet.len() {
            return None;
        }
    }

    for _ in 0..ancount {
        let (_, next_offset) = read_dns_name(packet, offset)?;
        if next_offset + 10 > packet.len() {
            return None;
        }
        let rtype = u16::from_be_bytes([packet[next_offset], packet[next_offset + 1]]);
        let rclass = u16::from_be_bytes([packet[next_offset + 2], packet[next_offset + 3]]);
        let rdlength =
            u16::from_be_bytes([packet[next_offset + 8], packet[next_offset + 9]]) as usize;
        let rdata_start = next_offset + 10;
        let rdata_end = rdata_start + rdlength;
        if rdata_end > packet.len() {
            return None;
        }
        if rtype == 12 && rclass == 1 {
            if let Some((ptr_name, _)) = read_dns_name(packet, rdata_start) {
                let trimmed = ptr_name.trim_end_matches('.').trim().to_string();
                if !trimmed.is_empty() {
                    return Some((rcode, Some(trimmed)));
                }
            }
        }
        offset = rdata_end;
    }

    Some((rcode, None))
}

fn reverse_dns(
    ip: Ipv4Addr,
    dns_servers: &[Ipv4Addr],
    hosts_map: &HashMap<Ipv4Addr, String>,
    timeout_ms: u32,
) -> Option<String> {
    if ip.is_loopback() {
        return Some("localhost".to_string());
    }
    if dns_servers.is_empty() {
        return hosts_map.get(&ip).cloned();
    }

    let oct = ip.octets();
    let txid = 0x544Du16 ^ (((oct[2] as u16) << 8) | (oct[3] as u16));
    let query = build_ptr_query(ip, txid);

    let mut pending: Vec<(UdpSocket, bool)> = Vec::with_capacity(dns_servers.len().min(6));
    for &server in dns_servers.iter().take(6) {
        if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
            let _ = sock.set_nonblocking(true);
            let addr = SocketAddr::V4(SocketAddrV4::new(server, 53));
            if sock.send_to(&query, addr).is_ok() {
                pending.push((sock, true));
            }
        }
    }
    if pending.is_empty() {
        return hosts_map.get(&ip).cloned();
    }

    let budget = Duration::from_millis(timeout_ms.saturating_mul(2).clamp(350, 600) as u64);
    let deadline = Instant::now() + budget;
    let mut buf = [0u8; 512];
    let ip_str = ip.to_string();

    loop {
        let mut any_active = false;
        for (sock, active) in &mut pending {
            if !*active {
                continue;
            }
            loop {
                match sock.recv_from(&mut buf) {
                    Ok((len, _)) => {
                        if let Some((_rcode, maybe_name)) = parse_ptr_response(&buf[..len], txid) {
                            if let Some(name) = maybe_name {
                                if name != ip_str {
                                    return Some(name);
                                }
                            }
                            *active = false;
                            break;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        any_active = true;
                        break;
                    }
                    Err(_) => {
                        *active = false;
                        break;
                    }
                }
            }
        }

        if !any_active {
            break;
        }
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        thread::sleep((deadline - now).min(Duration::from_millis(4)));
    }

    hosts_map.get(&ip).cloned()
}

fn netbios_name(ip: Ipv4Addr, timeout_ms: u32) -> Option<String> {
    const NBSTAT_PACKET: [u8; 50] = [
        0x80, 0xf0, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x20, 0x43, 0x4b,
        0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41,
        0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41,
        0x00, 0x00, 0x21, 0x00, 0x01,
    ];
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    let timeout = Duration::from_millis(timeout_ms.clamp(80, 150) as u64);
    let _ = socket.set_read_timeout(Some(timeout));
    let _ = socket.set_write_timeout(Some(timeout));
    socket
        .send_to(&NBSTAT_PACKET, SocketAddr::V4(SocketAddrV4::new(ip, 137)))
        .ok()?;
    let mut buf = [0u8; 512];
    let (len, _) = socket.recv_from(&mut buf).ok()?;
    if len < 57 {
        return None;
    }
    let num_names = buf[56] as usize;
    let mut offset = 57;
    for _ in 0..num_names {
        if offset + 18 > len {
            break;
        }
        let name_bytes = &buf[offset..offset + 15];
        let name_type = buf[offset + 15];
        let flags = u16::from_be_bytes([buf[offset + 16], buf[offset + 17]]);
        let is_group = (flags & 0x8000) != 0;
        if !is_group && (name_type == 0x00 || name_type == 0x20) {
            let name = String::from_utf8_lossy(name_bytes).trim().to_string();
            if !name.is_empty() {
                return Some(name);
            }
        }
        offset += 18;
    }
    None
}

fn select_probe_ports(ports: &[u16], is_local: bool) -> Vec<u16> {
    if ports.is_empty() {
        return Vec::new();
    }
    let max_probes = if is_local { 1 } else { 2 };
    let mut selected = Vec::with_capacity(max_probes);
    for &preferred in &[445u16, 80, 443, 22, 3389] {
        if ports.contains(&preferred) && !selected.contains(&preferred) {
            selected.push(preferred);
            if selected.len() >= max_probes {
                return selected;
            }
        }
    }
    for &p in ports {
        if !selected.contains(&p) {
            selected.push(p);
            if selected.len() >= max_probes {
                break;
            }
        }
    }
    selected
}

fn dedup_ports(raw_ports: impl Iterator<Item = u16>) -> Vec<u16> {
    let mut out = Vec::new();
    for p in raw_ports {
        if p > 0 && !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

#[cfg(windows)]
fn discover_host(
    ip: Ipv4Addr,
    icmp: Option<&IcmpHandle>,
    local_subnets: &[(u32, u32)],
    probe_ports_local: &[u16],
    probe_ports_remote: &[u16],
    timeout_ms: u32,
    probe_tcp: bool,
) -> HostResult {
    let mut rtt_ms = icmp_ping_with_handle(icmp, ip, timeout_ms);
    let mut alive = rtt_ms.is_some();
    let mut mac = None;
    let mut open_ports = Vec::new();

    let is_local = is_local_subnet(ip, local_subnets);
    if !alive && is_local {
        mac = arp_mac(ip);
        if mac.is_some() {
            alive = true;
        }
    }

    if !alive && probe_tcp {
        let probe_ports = if is_local {
            probe_ports_local
        } else {
            probe_ports_remote
        };
        if !probe_ports.is_empty() {
            let probe_timeout = Duration::from_millis(timeout_ms.min(100) as u64);
            for &p in probe_ports {
                let probe_start = Instant::now();
                let addr = SocketAddr::V4(SocketAddrV4::new(ip, p));
                if TcpStream::connect_timeout(&addr, probe_timeout).is_ok() {
                    alive = true;
                    rtt_ms = Some(probe_start.elapsed().as_millis() as u32);
                    open_ports.push(PortInfo {
                        port: p,
                        service: service_name(p),
                    });
                    break;
                }
            }
        }
    }

    HostResult {
        ip,
        alive,
        rtt_ms,
        hostname: None,
        netbios_name: None,
        mac,
        open_ports,
    }
}

#[cfg(not(windows))]
fn discover_host(
    ip: Ipv4Addr,
    _icmp: Option<&()>,
    _local_subnets: &[(u32, u32)],
    _probe_ports_local: &[u16],
    probe_ports_remote: &[u16],
    timeout_ms: u32,
    probe_tcp: bool,
) -> HostResult {
    let mut rtt_ms = None;
    let mut alive = false;
    let mut open_ports = Vec::new();

    if probe_tcp && !probe_ports_remote.is_empty() {
        let probe_timeout = Duration::from_millis(timeout_ms.min(100) as u64);
        for &p in probe_ports_remote {
            let probe_start = Instant::now();
            let addr = SocketAddr::V4(SocketAddrV4::new(ip, p));
            if TcpStream::connect_timeout(&addr, probe_timeout).is_ok() {
                alive = true;
                rtt_ms = Some(probe_start.elapsed().as_millis() as u32);
                open_ports.push(PortInfo {
                    port: p,
                    service: service_name(p),
                });
                break;
            }
        }
    }

    HostResult {
        ip,
        alive,
        rtt_ms,
        hostname: None,
        netbios_name: None,
        mac: None,
        open_ports,
    }
}

fn main() {
    #[cfg(windows)]
    {
        let mut wsa_data = [0u8; 408];
        unsafe {
            WSAStartup(0x0202, wsa_data.as_mut_ptr());
        }
    }

    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "--local-subnets") {
        let subnets = get_local_subnets();
        let json_items: Vec<String> = subnets.iter().map(|s| json_escape(s)).collect();
        println!("{{\"subnets\":[{}]}}", json_items.join(","));
        #[cfg(windows)]
        unsafe {
            WSACleanup();
        }
        return;
    }

    if let Some(default_name) = parse_pick_save_csv_arg(&args) {
        let picked = pick_save_csv_dialog(default_name.as_deref());
        println!("{}", format_pick_save_csv_json(picked.as_deref()));
        #[cfg(windows)]
        unsafe {
            WSACleanup();
        }
        return;
    }

    let mut targets: Vec<Ipv4Addr> = Vec::new();
    let mut ports: Vec<u16> = vec![21, 22, 23, 80, 135, 139, 443, 445, 3389, 5900, 8080, 9100];
    let mut timeout_ms: u32 = 200;
    let mut concurrency: usize = 128;
    let mut probe_tcp = true;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--targets" if i + 1 < args.len() => {
                for raw in args[i + 1].split(',') {
                    if let Ok(ip) = raw.trim().parse::<Ipv4Addr>() {
                        targets.push(ip);
                    }
                }
                i += 2;
            }
            "--ports" if i + 1 < args.len() => {
                let raw_ports = args[i + 1].trim();
                if raw_ports.is_empty() || raw_ports == "none" {
                    ports.clear();
                } else {
                    ports = dedup_ports(
                        raw_ports
                            .split(',')
                            .filter_map(|p| p.trim().parse::<u16>().ok()),
                    );
                }
                i += 2;
            }
            "--timeout-ms" if i + 1 < args.len() => {
                if let Ok(t) = args[i + 1].trim().parse::<u32>() {
                    timeout_ms = t.clamp(80, 3000);
                }
                i += 2;
            }
            "--concurrency" if i + 1 < args.len() => {
                if let Ok(c) = args[i + 1].trim().parse::<usize>() {
                    concurrency = c.clamp(1, 256);
                }
                i += 2;
            }
            "--no-tcp-probe" => {
                probe_tcp = false;
                i += 1;
            }
            _ => {
                i += 1;
            }
        }
    }

    if targets.is_empty() {
        println!("{{\"hosts\":[]}}");
        #[cfg(windows)]
        unsafe {
            WSACleanup();
        }
        return;
    }

    let local_subnets = get_local_subnet_masks();
    let probe_ports_local = select_probe_ports(&ports, true);
    let probe_ports_remote = select_probe_ports(&ports, false);

    // Phase 1: Fast parallel discovery across all targets
    let discovery_workers = targets.len().min(concurrency.max(64)).clamp(1, 256);
    let next_discovery = AtomicUsize::new(0);
    let discovery_results: Mutex<Vec<(usize, HostResult)>> =
        Mutex::new(Vec::with_capacity(targets.len()));

    thread::scope(|s| {
        for _ in 0..discovery_workers {
            s.spawn(|| {
                #[cfg(windows)]
                let icmp = IcmpHandle::open();
                #[cfg(not(windows))]
                let icmp: Option<()> = None;

                let mut local_batch: Vec<(usize, HostResult)> = Vec::new();
                loop {
                    let idx = next_discovery.fetch_add(1, Ordering::Relaxed);
                    if idx >= targets.len() {
                        break;
                    }
                    let res = discover_host(
                        targets[idx],
                        icmp.as_ref(),
                        &local_subnets,
                        &probe_ports_local,
                        &probe_ports_remote,
                        timeout_ms,
                        probe_tcp,
                    );
                    local_batch.push((idx, res));
                }

                if !local_batch.is_empty() {
                    if let Ok(mut guard) = discovery_results.lock() {
                        guard.extend(local_batch);
                    }
                }
            });
        }
    });

    let mut ordered = discovery_results.into_inner().unwrap_or_default();
    ordered.sort_by_key(|(idx, _)| *idx);
    let mut hosts: Vec<HostResult> = ordered.into_iter().map(|(_, h)| h).collect();

    let alive_indices: Vec<usize> = hosts
        .iter()
        .enumerate()
        .filter_map(|(idx, h)| if h.alive { Some(idx) } else { None })
        .collect();

    // Phase 2: Parallel port scanning and host enrichment only for alive hosts
    if !alive_indices.is_empty() {
        let dns_servers = get_system_dns_servers();
        let hosts_map = load_hosts_map();

        let mut port_tasks: Vec<(usize, u16)> =
            Vec::with_capacity(alive_indices.len() * ports.len());
        let mut enrich_tasks: Vec<(usize, EnrichKind)> =
            Vec::with_capacity(alive_indices.len() * 3);

        for &host_idx in &alive_indices {
            let h = &hosts[host_idx];
            for &p in &ports {
                if !h.open_ports.iter().any(|op| op.port == p) {
                    port_tasks.push((host_idx, p));
                }
            }
            if h.mac.is_none() && is_local_subnet(h.ip, &local_subnets) {
                enrich_tasks.push((host_idx, EnrichKind::Mac));
            }
            enrich_tasks.push((host_idx, EnrichKind::Netbios));
            enrich_tasks.push((host_idx, EnrichKind::Dns));
        }

        let host_ports: Vec<Mutex<Vec<u16>>> =
            (0..hosts.len()).map(|_| Mutex::new(Vec::new())).collect();
        let host_metas: Vec<Mutex<HostMeta>> = (0..hosts.len())
            .map(|_| {
                Mutex::new(HostMeta {
                    hostname: None,
                    netbios_name: None,
                    mac: None,
                })
            })
            .collect();

        let port_timeout = Duration::from_millis(timeout_ms.clamp(100, 1500) as u64);
        let next_port_task = AtomicUsize::new(0);
        let next_enrich_task = AtomicUsize::new(0);
        let port_workers = port_tasks.len().min(128);
        let enrich_workers = enrich_tasks.len().min(128);

        thread::scope(|s| {
            for _ in 0..port_workers {
                s.spawn(|| loop {
                    let t_idx = next_port_task.fetch_add(1, Ordering::Relaxed);
                    if t_idx >= port_tasks.len() {
                        break;
                    }
                    let (host_idx, port) = port_tasks[t_idx];
                    let addr = SocketAddr::V4(SocketAddrV4::new(hosts[host_idx].ip, port));
                    if TcpStream::connect_timeout(&addr, port_timeout).is_ok() {
                        if let Ok(mut guard) = host_ports[host_idx].lock() {
                            guard.push(port);
                        }
                    }
                });
            }

            for _ in 0..enrich_workers {
                s.spawn(|| loop {
                    let t_idx = next_enrich_task.fetch_add(1, Ordering::Relaxed);
                    if t_idx >= enrich_tasks.len() {
                        break;
                    }
                    let (host_idx, kind) = enrich_tasks[t_idx];
                    let ip = hosts[host_idx].ip;
                    match kind {
                        EnrichKind::Mac => {
                            if let Some(m) = arp_mac(ip) {
                                if let Ok(mut guard) = host_metas[host_idx].lock() {
                                    guard.mac = Some(m);
                                }
                            }
                        }
                        EnrichKind::Netbios => {
                            if let Some(nb) = netbios_name(ip, timeout_ms) {
                                if let Ok(mut guard) = host_metas[host_idx].lock() {
                                    guard.netbios_name = Some(nb);
                                }
                            }
                        }
                        EnrichKind::Dns => {
                            if let Some(dns) = reverse_dns(ip, &dns_servers, &hosts_map, timeout_ms)
                            {
                                if let Ok(mut guard) = host_metas[host_idx].lock() {
                                    guard.hostname = Some(dns);
                                }
                            }
                        }
                    }
                });
            }
        });

        let port_rank: HashMap<u16, usize> =
            ports.iter().enumerate().map(|(pos, &p)| (p, pos)).collect();

        for (host_idx, (ports_lock, meta_lock)) in
            host_ports.into_iter().zip(host_metas).enumerate()
        {
            let h = &mut hosts[host_idx];
            if !h.alive {
                continue;
            }
            if let Ok(extra_ports) = ports_lock.into_inner() {
                for p in extra_ports {
                    if !h.open_ports.iter().any(|op| op.port == p) {
                        h.open_ports.push(PortInfo {
                            port: p,
                            service: service_name(p),
                        });
                    }
                }
            }
            h.open_ports
                .sort_by_key(|op| port_rank.get(&op.port).copied().unwrap_or(usize::MAX));

            if let Ok(meta) = meta_lock.into_inner() {
                if h.mac.is_none() {
                    h.mac = meta.mac;
                }
                h.netbios_name = meta.netbios_name;
                h.hostname = meta.hostname;
            }
        }
    }

    let mut json_hosts = Vec::with_capacity(hosts.len());
    for h in hosts {
        let rtt_json = match h.rtt_ms {
            Some(v) => v.to_string(),
            None => "null".to_string(),
        };
        let host_json = match h.hostname.as_deref() {
            Some(v) => json_escape(v),
            None => "null".to_string(),
        };
        let nb_json = match h.netbios_name.as_deref() {
            Some(v) => json_escape(v),
            None => "null".to_string(),
        };
        let mac_json = match h.mac.as_deref() {
            Some(v) => json_escape(v),
            None => "null".to_string(),
        };
        let ports_json: Vec<String> = h
            .open_ports
            .iter()
            .map(|p| {
                format!(
                    "{{\"port\":{},\"service\":{}}}",
                    p.port,
                    json_escape(p.service)
                )
            })
            .collect();

        json_hosts.push(format!(
            "{{\"ip\":{},\"alive\":{},\"rttMs\":{},\"hostname\":{},\"netbiosName\":{},\"mac\":{},\"openPorts\":[{}]}}",
            json_escape(&h.ip.to_string()),
            h.alive,
            rtt_json,
            host_json,
            nb_json,
            mac_json,
            ports_json.join(",")
        ));
    }

    println!("{{\"hosts\":[{}]}}", json_hosts.join(","));

    #[cfg(windows)]
    unsafe {
        WSACleanup();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_is_local_subnet() {
        let subnets = vec![
            (u32::from(Ipv4Addr::new(10, 15, 11, 0)), 0xFFFFFF00),
            (u32::from(Ipv4Addr::new(172, 26, 48, 0)), 0xFFFFF000),
        ];
        assert!(is_local_subnet(Ipv4Addr::new(10, 15, 11, 42), &subnets));
        assert!(is_local_subnet(Ipv4Addr::new(172, 26, 63, 254), &subnets));
        assert!(!is_local_subnet(Ipv4Addr::new(10, 15, 12, 1), &subnets));
        assert!(!is_local_subnet(Ipv4Addr::new(8, 8, 8, 8), &subnets));
    }

    #[test]
    fn test_parse_hosts_content() {
        let content = "\
# comment
127.0.0.1 localhost
10.15.11.50 server01.tm.local server01 # inline
invalid line
10.15.11.50 duplicate.tm.local
";
        let map = parse_hosts_content(content);
        assert_eq!(
            map.get(&Ipv4Addr::LOCALHOST).map(String::as_str),
            Some("localhost")
        );
        assert_eq!(
            map.get(&Ipv4Addr::new(10, 15, 11, 50)).map(String::as_str),
            Some("server01.tm.local")
        );
    }

    #[test]
    fn test_ptr_query_and_compressed_response() {
        let query = build_ptr_query(Ipv4Addr::new(10, 15, 11, 35), 0x1234);
        assert_eq!(&query[0..2], &[0x12, 0x34]);

        // Build DNS PTR response echoing question + answer with pointer to label
        let mut resp = query.clone();
        resp[2] = 0x81; // QR=1, RD=1
        resp[3] = 0x80; // RA=1, RCODE=0
        resp[7] = 0x01; // ANCOUNT=1
                        // Answer NAME = pointer to question name at offset 12 (0xC00C)
        resp.extend_from_slice(&[0xC0, 0x0C]);
        resp.extend_from_slice(&[0x00, 0x0C]); // TYPE PTR
        resp.extend_from_slice(&[0x00, 0x01]); // CLASS IN
        resp.extend_from_slice(&[0x00, 0x00, 0x03, 0x84]); // TTL 900
                                                           // RDATA: pc5700.tm.local (6+1+2+1+5+1+1 = 17 bytes)
        let rdata = [
            6, b'p', b'c', b'5', b'7', b'0', b'0', 2, b't', b'm', 5, b'l', b'o', b'c', b'a', b'l',
            0,
        ];
        resp.extend_from_slice(&(rdata.len() as u16).to_be_bytes());
        resp.extend_from_slice(&rdata);

        let parsed = parse_ptr_response(&resp, 0x1234);
        assert_eq!(parsed, Some((0, Some("pc5700.tm.local".to_string()))));
        assert_eq!(parse_ptr_response(&resp, 0x9999), None);
    }

    #[test]
    fn test_select_probe_ports_and_dedup() {
        let deduped = dedup_ports([80, 445, 80, 0, 22, 445].into_iter());
        assert_eq!(deduped, vec![80, 445, 22]);
        assert_eq!(select_probe_ports(&deduped, true), vec![445]);
        assert_eq!(select_probe_ports(&deduped, false), vec![445, 80]);
        assert_eq!(select_probe_ports(&[22, 3306], false), vec![22, 3306]);
    }

    #[test]
    fn test_parse_pick_save_csv_arg() {
        let s = |v: &[&str]| v.iter().map(|x| (*x).to_string()).collect::<Vec<String>>();

        assert_eq!(parse_pick_save_csv_arg(&s(&["ip-scanner.exe"])), None);
        assert_eq!(
            parse_pick_save_csv_arg(&s(&["ip-scanner.exe", "--local-subnets"])),
            None
        );
        assert_eq!(
            parse_pick_save_csv_arg(&s(&["ip-scanner.exe", "--pick-save-csv"])),
            Some(None)
        );
        assert_eq!(
            parse_pick_save_csv_arg(&s(&["ip-scanner.exe", "--pick-save-csv", ""])),
            Some(None)
        );
        assert_eq!(
            parse_pick_save_csv_arg(&s(&["ip-scanner.exe", "--pick-save-csv", "--other"])),
            Some(None)
        );
        assert_eq!(
            parse_pick_save_csv_arg(&s(&["ip-scanner.exe", "--pick-save-csv", "scan-01.csv"])),
            Some(Some("scan-01.csv".to_string()))
        );
        assert_eq!(
            parse_pick_save_csv_arg(&s(&["ip-scanner.exe", "--pick-save-csv=scan-02.csv"])),
            Some(Some("scan-02.csv".to_string()))
        );
    }

    #[test]
    fn test_save_file_buffer_and_extract() {
        let default_buf = prepare_save_file_buffer(None);
        assert_eq!(default_buf.len(), 4096);
        assert_eq!(extract_utf16_z_string(&default_buf), "ip-scan.csv");

        let empty_buf = prepare_save_file_buffer(Some("   "));
        assert_eq!(extract_utf16_z_string(&empty_buf), "ip-scan.csv");

        let custom_buf = prepare_save_file_buffer(Some("отчёт-сети.csv"));
        assert_eq!(extract_utf16_z_string(&custom_buf), "отчёт-сети.csv");

        let nul_buf = prepare_save_file_buffer(Some("a\0b.csv"));
        assert_eq!(extract_utf16_z_string(&nul_buf), "ab.csv");
    }

    #[test]
    fn test_format_pick_save_csv_json() {
        assert_eq!(format_pick_save_csv_json(None), "{\"path\":null}");
        assert_eq!(format_pick_save_csv_json(Some("")), "{\"path\":null}");
        assert_eq!(
            format_pick_save_csv_json(Some(r#"C:\Exports\scan "1".csv"#)),
            r#"{"path":"C:\\Exports\\scan \"1\".csv"}"#
        );
    }

    #[cfg(all(windows, target_arch = "x86_64"))]
    #[test]
    fn test_open_file_name_w_size() {
        assert_eq!(size_of::<OpenFileNameW>(), 152);
    }
}
