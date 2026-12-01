use super::{selection, Node};
use crate::{
    repository::{self, Catalog},
    routes::{ApiResult, Filters},
};
use rusqlite::params;
use serde_json::{json, Value};

const VIEWS: &[&str] = &["all", "network", "files", "runtime", "workload"];

#[derive(Clone, Copy)]
enum Source {
    Tls,
    Aead,
    File,
    Identity,
    Filter,
    ApiResponse,
    Controller,
    Image,
    ApiRequest,
    Network,
}

impl Source {
    const ORDER: [Self; 10] = [
        Self::Tls,
        Self::Aead,
        Self::File,
        Self::Identity,
        Self::Filter,
        Self::ApiResponse,
        Self::Controller,
        Self::Image,
        Self::ApiRequest,
        Self::Network,
    ];

    fn kind(self) -> &'static str {
        match self {
            Self::Tls => "tls",
            Self::Aead => "aead",
            Self::File => "file",
            Self::Identity => "runtime_identity",
            Self::Filter => "packet_filter",
            Self::ApiResponse | Self::ApiRequest => "api_action",
            Self::Controller | Self::Image => "workload",
            Self::Network => "network_buffer",
        }
    }

    fn view(self) -> &'static str {
        match self {
            Self::Tls | Self::Network => "network",
            Self::Aead | Self::Identity => "runtime",
            Self::File => "files",
            Self::Filter => "network",
            Self::ApiResponse | Self::Controller | Self::Image | Self::ApiRequest => "workload",
        }
    }

    fn matches_view(self, view: &str) -> bool {
        view == "all"
            || view == self.view()
            || (view == "files" && matches!(self, Self::Aead))
            || (view == "runtime" && matches!(self, Self::Filter))
    }

    fn query(self, node: &Node<'_>) -> Option<String> {
        match self {
            Self::Tls | Self::Aead | Self::Network => self.sessions(node),
            Self::File | Self::Identity => self.drift(node),
            Self::Filter => packet_filter(node),
            Self::ApiResponse => api_response(node),
            Self::Controller => controller(node),
            Self::Image => image(node),
            Self::ApiRequest => api_request(node),
        }
    }

    fn sessions(self, node: &Node<'_>) -> Option<String> {
        let cols = [
            "session_id",
            "node_name",
            "pod_uid",
            "pod_name",
            "pod_namespace",
            "process_key",
            "comm",
            "protocol",
            "source_kind",
            "direction",
            "byte_length",
            "basis_json",
            "preview_utf8",
            "path_or_uri",
            "method_or_status",
            "remote_endpoint",
            "peer_pod_name",
            "peer_pod_uid",
            "sock_address",
            "fd",
        ];
        let table = "session_buffers";
        if !has(node, table, &cols[..12]) {
            return None;
        }
        let predicate = match self {
            Self::Tls => "s.protocol='tls' AND CASE WHEN json_valid(s.basis_json)
                THEN json_extract(s.basis_json,'$.tag_verified')=1 ELSE 0 END",
            Self::Aead => "s.protocol='aead' AND CASE WHEN json_valid(s.basis_json)
                THEN json_extract(s.basis_json,'$.tag_verified')=1 ELSE 0 END",
            Self::Network => "nullif(s.process_key,'') IS NOT NULL AND (
                s.source_kind='core_rw_buffer'
                OR (s.source_kind='kernel_socket_queue' AND {socket} IS NOT NULL AND {fd} IS NOT NULL))",
            _ => return None,
        };
        // Older databases may omit the display-only columns.
        let col = |name: &'static str| {
            if node.caps.has_col(table, name) {
                format!("s.{name}")
            } else {
                "NULL".into()
            }
        };
        let data = cols
            .into_iter()
            .skip(5)
            .map(|name| format!("'{name}',{}", col(name)))
            .collect::<Vec<_>>()
            .join(",");
        Some(format!(
            "SELECT s.session_id AS id,s.node_name AS node,s.pod_uid AS pod_uid,s.pod_name AS pod,
                s.process_key AS process_key,s.comm AS process,json_object({data}) AS record,
                CASE s.source_kind WHEN 'kernel_socket_queue' THEN 0 ELSE 1 END AS priority
             FROM session_buffers s WHERE s.byte_length>0 AND ({})",
            predicate
                .replace("{socket}", &col("sock_address"))
                .replace("{fd}", &col("fd")),
        ))
    }

    fn drift(self, node: &Node<'_>) -> Option<String> {
        let table = "container_drift_files";
        let cols = [
            "drift_id",
            "node_name",
            "pod_uid",
            "pod_name",
            "pod_namespace",
            "host_pid",
            "comm",
            "drift_kind",
            "backing_source",
            "path",
            "unlinked",
            "is_executable",
            "elf_classification",
            "size_bytes",
            "recovered_bytes",
        ];
        if !has(node, table, &cols) {
            return None;
        }
        let decrypted = if has(node, table, &["decrypted_status", "decrypted_basis_json"]) {
            "CASE WHEN d.decrypted_status='tag_verified' AND json_valid(d.decrypted_basis_json)
                 AND json_extract(d.decrypted_basis_json,'$.tag_verified')=1
                 THEN d.decrypted_basis_json END"
        } else {
            "NULL"
        };
        let config_has_content = if node.caps.has_col(table, "preview_text") {
            "d.backing_source='kernel_page_residual' AND length(trim(d.preview_text))>0"
        } else {
            "0"
        };
        let mapping_has_file = if node.caps.has_col(table, "file_id") {
            "d.file_id IS NOT NULL"
        } else {
            "0"
        };
        let filter = if matches!(self, Self::Identity) {
            "d.drift_kind='identity_mismatch' OR (d.drift_kind='modified_exec_vma'
                AND (d.recovered_bytes>0 OR d.backing_source='kernel_code_anomaly'))"
                .to_owned()
        } else {
            format!(
                "d.drift_kind IN ('memfd_fileless','unlinked_artifact')
                 OR ({decrypted}) IS NOT NULL
                 OR (d.drift_kind='host_persistence_config' AND (d.recovered_bytes>0 OR ({config_has_content})))
                 OR (d.drift_kind IN ('writable_container_artifact','temporary_archive') AND d.recovered_bytes>0)
                 OR d.drift_kind IN ('host_socket_mount','host_path_mount','host_file_write')"
            )
        };
        let process_key = if has(
            node,
            "processes",
            &["process_key", "pod_uid", "host_pid", "comm"],
        ) {
            "(SELECT CASE WHEN count(*)=1 THEN min(p.process_key) END FROM processes p
              WHERE p.host_pid=d.host_pid AND p.pod_uid IS d.pod_uid AND p.comm=d.comm)"
        } else {
            "NULL"
        };
        let data = cols
            .into_iter()
            .skip(4)
            .map(|name| format!("'{name}',d.{name}"))
            .collect::<Vec<_>>()
            .join(",");
        Some(format!(
            "SELECT d.drift_id AS id,d.node_name AS node,d.pod_uid AS pod_uid,d.pod_name AS pod,
                {process_key} AS process_key,d.comm AS process,
                json_object({data},'decryption',{decrypted},'mapping_has_file',{mapping_has_file}) AS record,
                CASE WHEN ({decrypted}) IS NOT NULL THEN 0
                     WHEN d.recovered_bytes>0 OR ({config_has_content}) THEN 1
                     WHEN d.unlinked=1 OR {process_key} IS NOT NULL THEN 2
                     ELSE 3 END AS priority
             FROM container_drift_files d WHERE ({filter})",
        ))
    }
}

pub fn list(c: &Catalog, f: &Filters, _: Option<&str>) -> ApiResult {
    Filters::require_values(f.view.as_deref(), VIEWS)?;
    let picked = selection(c, f)?;
    let view = f.view.as_deref().unwrap_or("all");
    let limit = f.limit.unwrap_or(50);
    let offset = f.offset.unwrap_or(0);
    let mut skip = offset;
    let mut rows = Vec::new();
    let mut total = 0usize;
    let mut available = false;
    for source in Source::ORDER.into_iter().filter(|s| s.matches_view(view)) {
        for node in &picked.nodes {
            let Some(query) = source.query(node) else {
                continue;
            };
            available = true;
            let db = node.db;
            let scope = format!(
                "FROM ({query}) q WHERE (?1 IS NULL OR q.pod_uid=?1)
                    AND (?2 IS NULL OR q.process_key=?2)"
            );
            let pod = f.pod_uid.as_deref();
            let process = picked.process_key.as_deref();
            let count: usize = db.query_row(
                &format!("SELECT count(*) {scope}"),
                params![pod, process],
                |r| r.get(0),
            )?;
            total += count;
            if count <= skip {
                skip -= count;
                continue;
            }
            if rows.len() == limit {
                continue;
            }
            let order = if matches!(
                source,
                Source::Tls | Source::Aead | Source::Network | Source::File | Source::Identity
            ) {
                "q.priority,q.id"
            } else {
                "q.id"
            };
            let mut stmt = db.prepare(&format!(
                "SELECT CAST(q.id AS TEXT),q.node,q.pod,q.process,q.record {scope}
                    ORDER BY {order} LIMIT ?3 OFFSET ?4"
            ))?;
            let mut rs = stmt.query(params![pod, process, limit - rows.len(), skip])?;
            while let Some(r) = rs.next()? {
                let name = r
                    .get::<_, Option<String>>(1)?
                    .filter(|n| !n.is_empty())
                    .unwrap_or_else(|| node.name.clone());
                let pod: Option<String> = r.get(2)?;
                let comm: Option<String> = r.get(3)?;
                let data: Value = serde_json::from_str(&r.get::<_, String>(4)?)?;
                let id = repository::id(
                    "activity",
                    (&node.id, source.kind(), r.get::<_, String>(0)?),
                );
                rows.push(render(source, id, name, pod, comm, &data));
            }
            skip = 0;
        }
    }
    Ok(json!({
        "status": if available { "available" } else { "unavailable" },
        "total":total,"items":rows,"offset":offset,"limit":limit,
    }))
}

fn has(node: &Node<'_>, table: &str, columns: &[&str]) -> bool {
    node.caps.has_table(table)
        && columns
            .iter()
            .all(|column| node.caps.has_col(table, column))
}

fn packet_filter(node: &Node<'_>) -> Option<String> {
    let filters = has(
        node,
        "kernel_field_reads",
        &[
            "owner_address",
            "owner_type",
            "member",
            "status",
            "target_address",
            "value_text",
        ],
    );
    if !has(node, "kernel_sockets", &["sock_address", "family"]) {
        return None;
    }
    let owns = has(node, "kernel_fds", &["sk_address", "fd", "process_key"])
        && has(
            node,
            "processes",
            &["process_key", "pod_uid", "pod_name", "comm"],
        );
    let observed = if node.caps.has_col("kernel_fds", "observed_process_key") {
        "AND k.observed_process_key=k.process_key"
    } else {
        ""
    };
    let (uid, pod, proc, comm, fd) = if owns {
        ("p.pod_uid", "p.pod_name", "k.process_key", "p.comm", "k.fd")
    } else {
        ("NULL", "NULL", "NULL", "NULL", "NULL")
    };
    let joins = if owns {
        format!(
            "LEFT JOIN kernel_fds k ON k.sk_address=u.sock_address {observed}
                 LEFT JOIN processes p ON p.process_key=k.process_key"
        )
    } else {
        String::new()
    };
    if !filters {
        if !owns {
            return None;
        }
        return Some(format!(
            "SELECT u.sock_address||':'||k.process_key||':'||k.fd AS id,NULL AS node,
                p.pod_uid AS pod_uid,p.pod_name AS pod,k.process_key AS process_key,p.comm AS process,
                json_object('family',u.family,'filter_read',0) AS record
             FROM kernel_sockets u {joins}
             WHERE upper(u.family) IN ('AF_PACKET','PACKET','17') AND p.process_key IS NOT NULL"
        ));
    }
    Some(format!(
        "SELECT s.owner_address||':'||coalesce({proc},'')||':'||coalesce({fd},'') AS id,
            NULL AS node,{uid} AS pod_uid,{pod} AS pod,{proc} AS process_key,{comm} AS process,
            json_object('family',u.family,'length',l.value_text,'filter_read',1) AS record
         FROM kernel_field_reads s JOIN kernel_sockets u ON u.sock_address='0x'||s.owner_address
         {joins}
         LEFT JOIN kernel_field_reads a ON a.owner_type='sk_filter' AND a.owner_address=s.target_address
             AND a.member='prog' AND a.status='observed'
         LEFT JOIN kernel_field_reads l ON l.owner_type='bpf_prog' AND l.owner_address=a.target_address
             AND l.member='len' AND l.status='observed'
         WHERE s.owner_type='sock' AND s.member='sk_filter' AND s.status='observed'
          AND s.target_address IS NOT NULL AND s.target_address<>'0000000000000000'
          AND upper(u.family) IN ('AF_PACKET','PACKET','17')",
    ))
}

fn api_response(node: &Node<'_>) -> Option<String> {
    let cols = [
        "fact_id",
        "audit_id",
        "stage",
        "verb",
        "request_uri",
        "resource",
        "namespace",
        "object_name",
        "authenticated_user",
        "bound_pod_uid",
        "response_code",
    ];
    if !has(node, "api_obs", &cols) || !has(node, "current_fact", &["fact_id", "certainty"]) {
        return None;
    }
    Some(
        "SELECT a.fact_id AS id,NULL AS node,a.bound_pod_uid AS pod_uid,NULL AS pod,
            NULL AS process_key,NULL AS process,
            json_object('verb',a.verb,'path',a.request_uri,'namespace',a.namespace,
                'object',trim(coalesce(a.resource,'')||' '||coalesce(a.object_name,'')),
                'actor',a.authenticated_user,'status',a.response_code) AS record
         FROM api_obs a JOIN current_fact f ON f.fact_id=a.fact_id
         WHERE f.certainty='observed' AND a.audit_id IS NOT NULL AND a.stage='ResponseComplete'
            AND a.response_code IS NOT NULL AND nullif(a.verb,'') IS NOT NULL"
            .into(),
    )
}

fn controller(node: &Node<'_>) -> Option<String> {
    let cols = [
        "chain_id",
        "chain_kind",
        "src_node",
        "src_pod_uid",
        "src_pod_name",
        "src_comm",
        "dst_pod_uid",
        "dst_pod_name",
        "confidence",
        "basis_json",
    ];
    if !has(node, "cross_layer_chains", &cols) {
        return None;
    }
    Some(
        "SELECT chain_id AS id,src_node AS node,
            CASE WHEN chain_kind='rbac_binding_chain' THEN dst_pod_uid ELSE src_pod_uid END AS pod_uid,
            CASE WHEN chain_kind='rbac_binding_chain' THEN
                CASE WHEN dst_pod_uid IS NOT NULL THEN dst_pod_name END ELSE src_pod_name END AS pod,
            NULL AS process_key,src_comm AS process,
            json_object('kind',chain_kind,'target',dst_pod_name,'confidence',confidence,
                'basis',CASE WHEN json_valid(basis_json) THEN basis_json END) AS record
         FROM cross_layer_chains WHERE
            (chain_kind IN ('k8s_controller_chain','k8s_pod_created','host_cron_chain') AND src_pod_uid IS NOT NULL)
            OR (chain_kind='rbac_binding_chain' AND CASE WHEN json_valid(basis_json)
                THEN json_extract(basis_json,'$.source')='k8s_rbac_json'
                    AND nullif(json_extract(basis_json,'$.role_ref'),'') IS NOT NULL
                    AND nullif(json_extract(basis_json,'$.subject'),'') IS NOT NULL
                ELSE 0 END)".into()
    )
}

fn image(node: &Node<'_>) -> Option<String> {
    if !has(
        node,
        "workload_image_flows",
        &[
            "flow_index",
            "node_name",
            "pod_uid",
            "pod_name",
            "record_json",
        ],
    ) {
        return None;
    }
    Some(
        "SELECT flow_index AS id,node_name AS node,pod_uid,pod_name AS pod,
            NULL AS process_key,NULL AS process,record_json AS record FROM workload_image_flows
         WHERE CASE WHEN json_valid(record_json) THEN json_extract(record_json,'$.image_identity.digest') IS NOT NULL ELSE 0 END".into()
    )
}

fn api_request(node: &Node<'_>) -> Option<String> {
    if !has(
        node,
        "api_usage_records",
        &["id", "node_name", "kind", "payload"],
    ) {
        return None;
    }
    Some(
        "SELECT id,node_name AS node,json_extract(payload,'$.holder.pod_uid') AS pod_uid,
            json_extract(payload,'$.holder.pod_name') AS pod,
            json_extract(payload,'$.holder.process_key') AS process_key,
            json_extract(payload,'$.holder.comm') AS process,payload AS record
         FROM api_usage_records WHERE kind='request' AND CASE WHEN json_valid(payload)
          THEN nullif(json_extract(payload,'$.api.resource'),'') IS NOT NULL
            AND nullif(json_extract(payload,'$.artifact.method'),'') IS NOT NULL
            AND nullif(json_extract(payload,'$.artifact.source'),'') IS NOT NULL
          ELSE 0 END"
            .into(),
    )
}

fn render(
    source: Source,
    id: String,
    node: String,
    pod: Option<String>,
    process: Option<String>,
    data: &Value,
) -> Value {
    let mut facts = Facts::default();
    let (label, subject, detail) = match source {
        Source::Tls | Source::Aead | Source::Network => render_session(source, data, &mut facts),
        Source::File | Source::Identity => render_file(source, data, &mut facts),
        Source::Filter => {
            let read = data["filter_read"].as_u64() == Some(1);
            facts.text(
                "Source",
                if read {
                    "Kernel packet socket and filter fields"
                } else {
                    "Kernel socket and file reference"
                },
            );
            facts.value("Program length", &data["length"]);
            (
                if read {
                    "Packet filter found on socket"
                } else {
                    "Packet socket recovered"
                },
                text(&data["family"]),
                None,
            )
        }
        Source::ApiResponse => {
            facts.text("Source", "Kubernetes audit response in memory");
            facts.value("Namespace", &data["namespace"]);
            facts.value("Actor", &data["actor"]);
            facts.value("Method", &data["verb"]);
            facts.value("State", &data["status"]);
            (
                "Kubernetes API response recovered",
                text(&data["object"]),
                text(&data["path"]),
            )
        }
        Source::Controller => {
            facts.text("Source", "Saved workload relationship");
            let basis: Value = data["basis"]
                .as_str()
                .and_then(|v| serde_json::from_str(v).ok())
                .unwrap_or_default();
            facts.value("Namespace", &basis["namespace"]);
            if data["kind"] == "rbac_binding_chain" {
                facts.value("Namespace", &basis["subject_namespace"]);
                facts.value("Role", &basis["role_ref"]);
                facts.value("Subject", &basis["subject"]);
            } else {
                facts.value("Related workload", &data["target"]);
            }
            let label = match data["kind"].as_str() {
                Some("k8s_pod_created") => "Pod creation record recovered",
                Some("host_cron_chain") => "Cron relationship recorded",
                Some("rbac_binding_chain") => "Kubernetes role binding recovered",
                _ => "Workload controller relationship recorded",
            };
            (
                label,
                text(&basis["binding_name"]).or_else(|| text(&data["target"])),
                None,
            )
        }
        Source::Image => {
            facts.text("Source", "Saved image identity");
            facts.value("Image", &data["image_identity"]["digest"]);
            ("Workload image identified", None, None)
        }
        Source::ApiRequest => {
            facts.text("Source", "Saved request fields in memory");
            facts.value("Method", &data["artifact"]["method"]);
            facts.value("Namespace", &data["api"]["namespace"]);
            facts.value("State", &data["artifact"]["response"]["status"]);
            (
                "Kubernetes-like request recovered",
                text(&data["api"]["resource"]),
                None,
            )
        }
    };
    json!({
        "id":id,"kind":source.kind(),"label":label,"subject":subject,
        "node":(!node.is_empty()).then_some(node),"pod":pod,"process":process,
        "detail":detail,"facts":facts.0,
    })
}

fn render_session(
    source: Source,
    data: &Value,
    facts: &mut Facts,
) -> (&'static str, Option<String>, Option<String>) {
    let kind = data["source_kind"].as_str().unwrap_or_default();
    let basis: Value = data["basis_json"]
        .as_str()
        .and_then(|v| serde_json::from_str(v).ok())
        .unwrap_or_default();
    let socket = data["sock_address"].as_str().is_some() && data["fd"].as_i64().is_some();
    let peer_queue = matches!(
        kind,
        "go_tls_decrypted_peer_skb" | "runtime_tls_decrypted_peer_skb" | "ktls_decrypted_peer_skb"
    );
    let verified_queue = matches!(
        kind,
        "go_tls_decrypted_skb"
            | "runtime_tls_decrypted_skb"
            | "ktls_decrypted_skb"
            | "go_tls_decrypted_rtx_skb"
            | "runtime_tls_decrypted_rtx_skb"
            | "ktls_decrypted_rtx_skb"
    );
    let queue = socket && (kind == "kernel_socket_queue" || verified_queue || peer_queue);
    let label = match source {
        Source::Tls if queue => "Authenticated TLS data recovered from socket buffer",
        Source::Tls => "Authenticated TLS data recovered from process memory",
        Source::Aead => "Authenticated encrypted data recovered",
        _ if queue => "Socket buffer data recovered",
        _ => "Process memory buffer recovered",
    };
    let location = if kind == "kernel_socket_queue" {
        "Kernel socket buffer"
    } else if queue {
        match data["direction"].as_str() {
            Some("inbound" | "receive") => "Kernel receive buffer",
            Some("outbound" | "retransmit" | "write") => "Kernel send buffer",
            _ => "Kernel socket buffer",
        }
    } else if kind == "aead_runtime_frame" {
        "Decoded runtime object or stack"
    } else if matches!(
        kind,
        "core_rw_buffer" | "go_tls_decrypted_core_buf" | "runtime_tls_decrypted_core_buf"
    ) {
        "Process memory"
    } else {
        "Saved decoder output"
    };
    facts.text("Source", location);
    facts.value("Saved bytes", &data["byte_length"]);
    facts.value("Namespace", &data["pod_namespace"]);
    facts.value("Protocol", &data["protocol"]);
    facts.value("Method", &data["method_or_status"]);
    if queue && !peer_queue {
        if data["peer_pod_uid"].as_str().is_some() && basis["peer_verified"] == true {
            facts.value("Peer", &data["peer_pod_name"]);
        }
        facts.value("Remote", &data["remote_endpoint"]);
    }
    if matches!(source, Source::Tls | Source::Aead) {
        facts.text("Authentication", "Tag verified");
        facts.value("Cipher", &basis["cipher"]);
        facts.value("Cipher", &basis["aead_algorithm"]);
    }
    let detail = if matches!(source, Source::Tls | Source::Aead) {
        text(&data["preview_utf8"])
    } else {
        None
    };
    (label, text(&data["path_or_uri"]), detail)
}

fn render_file(
    source: Source,
    data: &Value,
    facts: &mut Facts,
) -> (&'static str, Option<String>, Option<String>) {
    let kind = data["drift_kind"].as_str().unwrap_or_default();
    let mut label = match kind {
        "identity_mismatch" => "Process identity differs from executable",
        "modified_exec_vma" => "Executable memory difference recorded",
        "memfd_fileless" => "Memory-backed executable found",
        "unlinked_artifact" => "Unlinked file found",
        "host_persistence_config" => "Persistence configuration found",
        "temporary_archive" => "Temporary archive found",
        "host_socket_mount" | "host_path_mount" => "Host resource reference found",
        _ => "File evidence found",
    };
    facts.text(
        "Source",
        if matches!(source, Source::Identity) {
            "Saved process and executable evidence"
        } else {
            "Saved memory file evidence"
        },
    );
    facts.value("Namespace", &data["pod_namespace"]);
    facts.value("Format", &data["elf_classification"]);
    if let Some(bytes) = data["recovered_bytes"].as_u64() {
        facts.value("Saved bytes", &data["recovered_bytes"]);
        let state = match data["size_bytes"].as_u64() {
            _ if bytes == 0 => "No file bytes recovered",
            Some(size) if size == bytes => "All reported file bytes recovered",
            _ => "File bytes recovered in part",
        };
        facts.text("Completeness", state);
    }
    if let Some(decoded) = data["decryption"]
        .as_str()
        .and_then(|entry| serde_json::from_str::<Value>(entry).ok())
    {
        label = "Encrypted file material authenticated";
        facts.text("Authentication", "Tag verified");
        facts.value("Cipher", &decoded["cipher"]);
        facts.value("Plaintext bytes", &decoded["plaintext_bytes"]);
    }
    let subject = if kind == "modified_exec_vma" && data["mapping_has_file"].as_i64() != Some(1) {
        None
    } else {
        text(&data["path"])
    };
    (label, subject, None)
}

#[derive(Default)]
struct Facts(Vec<Value>);

impl Facts {
    fn text(&mut self, label: &str, value: &str) {
        if !value.is_empty() {
            self.0.push(json!({"label":label,"value":value}));
        }
    }
    fn value(&mut self, label: &str, value: &Value) {
        if let Some(value) = text(value) {
            self.text(label, &value);
        } else if value.is_number() {
            self.text(label, &value.to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authenticated_core_fragment_does_not_get_peer_or_direction() {
        let row = json!({
            "source_kind":"runtime_tls_decrypted_core_buf", "protocol":"tls",
            "direction":"outbound", "fd":3, "sock_address":"stale",
            "remote_endpoint":"remote", "peer_pod_uid":"uid", "peer_pod_name":"peer",
            "basis_json":"{\"tag_verified\":true}",
        });
        let mut facts = Facts::default();
        let (label, _, _) = render_session(Source::Tls, &row, &mut facts);
        assert_eq!(
            label,
            "Authenticated TLS data recovered from process memory"
        );
        assert!(facts
            .0
            .contains(&json!({"label":"Source","value":"Process memory"})));
        assert!(!facts
            .0
            .iter()
            .any(|v| v["label"] == "Peer" || v["label"] == "Remote"));
    }

    #[test]
    fn socket_queue_does_not_assign_send_or_remote_pod_from_text() {
        let row = json!({
            "source_kind":"kernel_socket_queue", "protocol":"wire_payload",
            "direction":"outbound", "fd":3, "sock_address":"socket",
            "remote_endpoint":"remote", "peer_pod_uid":"uid", "peer_pod_name":"peer",
        });
        let mut facts = Facts::default();
        let (label, _, _) = render_session(Source::Network, &row, &mut facts);
        assert_eq!(label, "Socket buffer data recovered");
        assert!(facts
            .0
            .contains(&json!({"label":"Source","value":"Kernel socket buffer"})));
        assert!(facts
            .0
            .contains(&json!({"label":"Remote","value":"remote"})));
        assert!(!facts.0.iter().any(|v| v["label"] == "Peer"));
    }
}

fn text(value: &Value) -> Option<String> {
    let value = value.as_str()?.trim();
    if value.is_empty() {
        return None;
    }
    Some(value.chars().take(512).collect())
}
