use rrudrok_storage_v13::{parse_hex_addr, FunctionFlowBlock, StoredFunctionFlow};
use std::collections::{BTreeMap, HashMap};

pub(crate) struct Instruction<'a> {
    pub mnemonic: &'a str,
    pub operands: &'a str,
    end: Option<u64>,
}

fn is_prefix(word: &str) -> bool {
    const PREFIXES: &[&str] = &[
        "lock", "rep", "repe", "repz", "repne", "repnz", "bnd", "notrack", "xacquire", "xrelease",
        "ht", "hnt", "cs", "ds", "es", "fs", "gs", "ss",
    ];
    PREFIXES.iter().any(|s| word.eq_ignore_ascii_case(s))
}

fn split_word(text: &str) -> (&str, &str) {
    let (word, rest) = text.split_once(char::is_whitespace).unwrap_or((text, ""));
    (word, rest.trim_start())
}

fn parse_line(line: &str) -> Option<(u64, Instruction<'_>)> {
    let (address, rest) = line.trim().split_once(':')?;
    let pc = parse_hex_addr(address)?;
    let rest = rest.trim();
    let (first, tail) = split_word(rest);
    // A legacy listing can omit the encoded bytes. FADD is also a hex word.
    let has_bytes = (2..=30).contains(&first.len())
        && first.len() % 2 == 0
        && first.bytes().all(|b| b.is_ascii_hexdigit())
        && !first.eq_ignore_ascii_case("fadd");
    let text = if has_bytes { tail } else { rest };
    let mut remaining = text;
    loop {
        let (word, operands) = split_word(remaining);
        if word.is_empty() {
            return None;
        }
        if !is_prefix(word) {
            let end = has_bytes
                .then(|| pc.checked_add((first.len() / 2) as u64))
                .flatten();
            let mnemonic_end = text.len() - remaining.len() + word.len();
            return Some((
                pc,
                Instruction {
                    mnemonic: &text[..mnemonic_end],
                    operands,
                    end,
                },
            ));
        }
        remaining = operands;
    }
}

pub(crate) fn instructions(text: &str) -> BTreeMap<u64, Instruction<'_>> {
    text.lines().filter_map(parse_line).collect()
}

fn user_trap(insn: &Instruction<'_>) -> bool {
    let opcode = insn.mnemonic.split_ascii_whitespace().last().unwrap_or("");
    if ["int3", "int1", "hlt"]
        .iter()
        .any(|s| opcode.eq_ignore_ascii_case(s))
    {
        return true;
    }
    let operand = insn.operands.split(';').next().unwrap_or("").trim();
    opcode.eq_ignore_ascii_case("int")
        && parse_hex_addr(operand).is_some_and(|v| matches!(v, 1 | 3))
}

pub(super) fn repair_trap_blocks(flow: &mut StoredFunctionFlow) {
    let Some(text) = flow.disassembly_text.as_deref() else {
        return;
    };
    // Saved rrudrok listings use lower-case Intel opcodes.
    if ![" int", " hlt", "\tint", "\thlt"]
        .iter()
        .any(|word| text.contains(word))
    {
        return;
    }
    let listing = instructions(text);
    let mut blocks = Vec::with_capacity(flow.blocks.len());
    let mut outgoing = HashMap::new();
    for block in flow.blocks.drain(..) {
        let bounds = parse_hex_addr(&block.start).zip(parse_hex_addr(&block.end));
        let Some((lo, hi)) = bounds.filter(|(lo, hi)| lo < hi) else {
            blocks.push(block);
            continue;
        };
        let mut next = lo;
        let mut count = 0;
        let mut traps = Vec::new();
        for (&pc, insn) in listing.range(lo..hi) {
            let Some(end) = insn.end.filter(|&end| pc == next && end <= hi) else {
                break;
            };
            count += 1;
            next = end;
            if user_trap(insn) && (end < hi || block.terminator != "trap") {
                traps.push((pc, end, count));
            }
        }
        if traps.is_empty() || next != hi || count != block.instructions {
            blocks.push(block);
            continue;
        }
        // Keep the old outgoing edges only on a surviving suffix. No ordinary
        // execution edge crosses the trap into the instruction after it.
        let mut start = block.start.clone();
        let mut consumed = 0;
        for (pc, end, total) in traps {
            let after = format!("{end:#x}");
            blocks.push(FunctionFlowBlock {
                start,
                end: after.clone(),
                instructions: total - consumed,
                terminator: "trap".into(),
                terminator_pc: Some(format!("{pc:#x}")),
                condition: None,
            });
            start = after;
            consumed = total;
        }
        let suffix = (consumed < count).then_some(start);
        outgoing.insert(lo, suffix.clone());
        if let Some(start) = suffix {
            blocks.push(FunctionFlowBlock {
                start,
                instructions: count - consumed,
                ..block
            });
        }
    }
    flow.blocks = blocks;
    flow.edges.retain_mut(|edge| {
        match parse_hex_addr(&edge.source).and_then(|pc| outgoing.get(&pc)) {
            Some(Some(start)) => edge.source.clone_from(start),
            Some(None) => return false,
            None => {}
        }
        true
    });
}
