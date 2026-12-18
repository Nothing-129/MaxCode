//! Discover only the public IPv4. The advertised port comes from the explicit
//! same-port router forwarding rule, not the NAT mapping of this probe socket.
use std::{net::Ipv4Addr, time::Duration};
use tokio::net::UdpSocket;
const COOKIE: [u8; 4] = [0x21, 0x12, 0xa4, 0x42];

pub(super) async fn discover() -> Option<Ipv4Addr> {
    async fn probe(host: &str) -> Option<Ipv4Addr> {
        let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await.ok()?;
        socket.connect((host, 3478)).await.ok()?;
        let mut request = [0u8; 20];
        request[1] = 1;
        request[4..8].copy_from_slice(&COOKIE);
        request[8..].copy_from_slice(&rand::random::<[u8; 12]>());
        socket.send(&request).await.ok()?;
        let mut buf = [0; 1500];
        let n = socket.recv(&mut buf).await.ok()?;
        mapped(&buf[..n], &request[4..])
    }
    for host in ["stun.cloudflare.com", "stun.nextcloud.com"] {
        if let Ok(Some(ip)) = tokio::time::timeout(Duration::from_secs(2), probe(host)).await {
            return Some(ip);
        }
    }
    None
}
fn mapped(buf: &[u8], transaction: &[u8]) -> Option<Ipv4Addr> {
    if buf.get(..2)? != [1, 1] || buf.get(4..20)? != transaction {
        return None;
    }
    let mut attrs = buf.get(20..20 + u16::from_be_bytes([buf[2], buf[3]]) as usize)?;
    while attrs.len() >= 4 {
        let len = u16::from_be_bytes([attrs[2], attrs[3]]) as usize;
        if attrs[..2] == [0, 0x20] && len == 8 && attrs.get(5) == Some(&1) {
            let address =
                u32::from_be_bytes(attrs.get(8..12)?.try_into().ok()?) ^ u32::from_be_bytes(COOKIE);
            let ip = Ipv4Addr::from(address);
            return (!ip.is_unspecified()
                && !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_multicast()
                && !ip.is_link_local()
                && !ip.is_broadcast())
            .then_some(ip);
        }
        attrs = attrs.get(4 + len.next_multiple_of(4)..)?;
    }
    None
}
#[test]
fn verifies_transaction_and_xor_address() {
    let mut buf = [0u8; 32];
    buf[..8].copy_from_slice(&[1, 1, 0, 12, 0x21, 0x12, 0xa4, 0x42]);
    buf[20..28].copy_from_slice(&[0, 32, 0, 8, 0, 1, 0, 0]);
    buf[28..].copy_from_slice(&(u32::from_be_bytes(COOKIE) ^ 0x08080404).to_be_bytes());
    assert_eq!(mapped(&buf, &buf[4..20]), Some(Ipv4Addr::new(8, 8, 4, 4)));
    assert!(mapped(&buf, &[0; 16]).is_none());
    for n in 0..32 {
        assert!(mapped(&buf[..n], &buf[4..20]).is_none())
    }
}
