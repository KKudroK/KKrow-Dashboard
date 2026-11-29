use ipnet::IpNet;
use rrudrok_storage::IndicatorCandidate;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

pub struct Candidate {
    pub kind: String,
    pub value: String,
    pub exclusion: Option<&'static str>,
}

fn public_ip(ip: IpAddr, cluster_cidrs: &[IpNet]) -> bool {
    if cluster_cidrs.iter().any(|network| network.contains(&ip)) {
        return false;
    }
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && a != 0
                && a < 224
                && !(a == 100 && (64..=127).contains(&b))
                && !(a == 192 && b == 0 && matches!(c, 0 | 192))
                && !(a == 192 && b == 88 && c == 99)
                && !(a == 198 && matches!(b, 18 | 19))
        }
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            (0x2000..=0x3fff).contains(&a)
                && !(a == 0x2001 && (b < 0x0200 || b == 0x0db8))
                && a != 0x2002
                && a != 0x3fff
        }
    }
}

pub fn domain_key(value: &str) -> Option<String> {
    let name = value.trim_end_matches('.').to_ascii_lowercase();
    let valid_label = |label: &str| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    };
    if name.len() > 253
        || !name.split('.').all(valid_label)
        || name == "example.com"
        || name.ends_with(".example.com")
        || name == "example.net"
        || name.ends_with(".example.net")
        || name == "example.org"
        || name.ends_with(".example.org")
        || name.ends_with(".arpa")
        || name == "arpa"
    {
        return None;
    }
    let suffix = psl::suffix(name.as_bytes())?;
    (suffix.is_known() && psl::domain(name.as_bytes()).is_some()).then_some(name)
}

pub struct LookupScope<'a> {
    pub cluster_cidrs: &'a [IpNet],
    pub approved_domains: &'a [String],
    pub local_domains: &'a [String],
}

pub fn classify(row: &IndicatorCandidate, scope: &LookupScope<'_>) -> Candidate {
    let raw = row.indicator_value.trim();
    let (value, exclusion) = match row.indicator_kind.as_str() {
        "ip" => match raw.parse::<IpAddr>().map(canonical_ip) {
            Ok(value) if public_ip(value, scope.cluster_cidrs) => (value.to_string(), None),
            _ => (raw.into(), Some("non_public_ip")),
        },
        "domain" => match domain_key(raw) {
            Some(value)
                if scope.local_domains.iter().any(|d| {
                    value == *d
                        || value
                            .strip_suffix(d.as_str())
                            .is_some_and(|prefix| prefix.ends_with('.'))
                }) =>
            {
                (value, Some("internal_domain"))
            }
            Some(value) if scope.approved_domains.contains(&value) => (value, None),
            Some(value) => (value, Some("domain_not_approved")),
            _ => (raw.into(), Some("non_public_domain")),
        },
        "sha256" => {
            let complete = row.hash_coverage.as_deref() == Some("complete")
                && row
                    .recovered_bytes
                    .zip(row.size_bytes)
                    .is_some_and(|(actual, expected)| actual == expected && actual > 0);
            let valid = raw.len() == 64 && raw.bytes().all(|b| b.is_ascii_hexdigit());
            (
                raw.to_ascii_lowercase(),
                (!(complete && valid)).then_some("incomplete_file_hash"),
            )
        }
        "url" => (raw.into(), Some("url_local_only")),
        _ => (raw.into(), Some("unsupported_indicator")),
    };
    Candidate {
        kind: row.indicator_kind.clone(),
        value,
        exclusion,
    }
}

pub fn canonical_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(ip) => ip
            .to_ipv4_mapped()
            .map(Ipv4Addr::into)
            .unwrap_or_else(|| Ipv6Addr::into(ip)),
        IpAddr::V4(_) => ip,
    }
}
