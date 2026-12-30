#!/usr/bin/env python3
"""
Assistente do HUB — Auditor de Logs Q&A & Radar de Prioridades (D1 / JSON / SQLite)

Uso:
  python3 logs_gui.py                          # Abre interface gráfica (Tkinter)
  python3 logs_gui.py --input export.json      # Carrega export JSON do wrangler d1
  python3 logs_gui.py --input export.json --days 7 --filter fallback --export-md audit.md
  python3 logs_gui.py --input export.json --query "estagio" --export-csv audit.csv
"""
from __future__ import annotations

import argparse
import csv
import json
import sqlite3
import subprocess
import sys
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

QUERY_SQL = (
    "SELECT id, created_at, message, response_text, intent, "
    "COALESCE(is_fallback, 0) AS is_fallback, "
    "COALESCE(disambiguated, 0) AS disambiguated, "
    "COALESCE(feedback, '') AS feedback, "
    "COALESCE(route, '') AS route, "
    "COALESCE(data_version, '') AS data_version "
    "FROM query_logs ORDER BY id DESC LIMIT 500;"
)

REPORTS_SQL = (
    "SELECT id, created_at, item_section, description, "
    "COALESCE(route, page_path, '') AS route, "
    "COALESCE(item_ref, item_section, '') AS item_ref, "
    "COALESCE(reason_chip, '') AS reason_chip, "
    "COALESCE(data_version, '') AS data_version "
    "FROM update_reports ORDER BY id DESC LIMIT 300;"
)


def parse_iso_timestamp(value: str) -> datetime | None:
    raw = str(value or "").strip()
    if not raw:
        return None
    normalized = raw.replace("Z", "+00:00").replace(" ", "T")
    try:
        dt = datetime.fromisoformat(normalized)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def normalize_row(raw: dict[str, Any]) -> dict[str, Any]:
    intent = str(raw.get("intent") or "unknown").strip()
    is_fallback = int(bool(raw.get("is_fallback") or intent == "fallback"))
    disambiguated = int(bool(raw.get("disambiguated") or intent == "disambiguation"))
    feedback = str(raw.get("feedback") or "").strip().lower()
    return {
        "id": raw.get("id", ""),
        "created_at": str(raw.get("created_at") or ""),
        "message": str(raw.get("message") or raw.get("query") or "").strip(),
        "response_text": str(raw.get("response_text") or "").strip(),
        "intent": intent,
        "is_fallback": is_fallback,
        "disambiguated": disambiguated,
        "feedback": feedback,
        "route": str(raw.get("route") or "").strip(),
        "data_version": str(raw.get("data_version") or "").strip(),
    }


def normalize_report(raw: dict[str, Any]) -> dict[str, Any]:
    item_section = str(raw.get("item_section") or raw.get("item") or "").strip()
    item_ref = str(raw.get("item_ref") or item_section or "geral").strip()
    return {
        "id": raw.get("id", ""),
        "created_at": str(raw.get("created_at") or ""),
        "item_section": item_section,
        "item_ref": item_ref,
        "description": str(raw.get("description") or "").strip(),
        "route": str(raw.get("route") or raw.get("page_path") or "").strip(),
        "reason_chip": str(raw.get("reason_chip") or "").strip(),
        "data_version": str(raw.get("data_version") or "").strip(),
    }


def load_rows_from_json(path: Path) -> list[dict[str, Any]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, list) and data and isinstance(data[0], dict) and "results" in data[0]:
        raw_rows = data[0].get("results") or []
    elif isinstance(data, dict) and isinstance(data.get("results"), list):
        raw_rows = data["results"]
    elif isinstance(data, dict) and isinstance(data.get("query_logs"), list):
        raw_rows = data["query_logs"]
    elif isinstance(data, list):
        raw_rows = data
    else:
        raw_rows = []
    return [normalize_row(r) for r in raw_rows if isinstance(r, dict)]


def load_reports_from_json(path: Path) -> list[dict[str, Any]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, dict) and isinstance(data.get("update_reports"), list):
        raw = data["update_reports"]
    elif isinstance(data, list) and data and isinstance(data[0], dict) and "item_section" in data[0]:
        raw = data
    else:
        raw = []
    return [normalize_report(r) for r in raw if isinstance(r, dict)]


def load_rows_from_sqlite(path: Path) -> list[dict[str, Any]]:
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    try:
        cols = {row[1] for row in conn.execute("PRAGMA table_info(query_logs)").fetchall()}
        if not cols:
            return []
        resp_expr = "response_text" if "response_text" in cols else "'' AS response_text"
        fb_expr = "COALESCE(is_fallback, 0) AS is_fallback" if "is_fallback" in cols else "CASE WHEN intent = 'fallback' THEN 1 ELSE 0 END AS is_fallback"
        dis_expr = "COALESCE(disambiguated, 0) AS disambiguated" if "disambiguated" in cols else "CASE WHEN intent = 'disambiguation' THEN 1 ELSE 0 END AS disambiguated"
        fdb_expr = "COALESCE(feedback, '') AS feedback" if "feedback" in cols else "'' AS feedback"
        route_expr = "COALESCE(route, '') AS route" if "route" in cols else "'' AS route"
        dv_expr = "COALESCE(data_version, '') AS data_version" if "data_version" in cols else "'' AS data_version"
        sql = f"SELECT id, created_at, message, {resp_expr}, intent, {fb_expr}, {dis_expr}, {fdb_expr}, {route_expr}, {dv_expr} FROM query_logs ORDER BY id DESC LIMIT 500"
        return [normalize_row(dict(row)) for row in conn.execute(sql).fetchall()]
    finally:
        conn.close()


def load_reports_from_sqlite(path: Path) -> list[dict[str, Any]]:
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    try:
        cols = {row[1] for row in conn.execute("PRAGMA table_info(update_reports)").fetchall()}
        if not cols:
            return []
        route_expr = "COALESCE(route, page_path, '') AS route" if "route" in cols else "COALESCE(page_path, '') AS route"
        ref_expr = "COALESCE(item_ref, item_section, '') AS item_ref" if "item_ref" in cols else "item_section AS item_ref"
        chip_expr = "COALESCE(reason_chip, '') AS reason_chip" if "reason_chip" in cols else "'' AS reason_chip"
        dv_expr = "COALESCE(data_version, '') AS data_version" if "data_version" in cols else "'' AS data_version"
        sql = f"SELECT id, created_at, item_section, description, {route_expr}, {ref_expr}, {chip_expr}, {dv_expr} FROM update_reports ORDER BY id DESC LIMIT 300"
        return [normalize_report(dict(row)) for row in conn.execute(sql).fetchall()]
    finally:
        conn.close()


def _exec_wrangler_sql(sql: str, db_name: str = "hub-assistente-db", remote: bool = True) -> list[dict[str, Any]]:
    cmd = ["npx", "wrangler", "d1", "execute", db_name, "--json", "--command", sql]
    if remote:
        cmd.insert(4, "--remote")
    out = subprocess.check_output(cmd, text=True, timeout=30)
    data = json.loads(out)
    return data[0].get("results", []) if isinstance(data, list) and data else []


def fetch_rows_from_wrangler(db_name: str = "hub-assistente-db", remote: bool = True) -> list[dict[str, Any]]:
    queries = (
        QUERY_SQL,
        (
            "SELECT id, created_at, message, response_text, intent, "
            "COALESCE(is_fallback, 0) AS is_fallback, COALESCE(disambiguated, 0) AS disambiguated, "
            "COALESCE(feedback, '') AS feedback FROM query_logs ORDER BY id DESC LIMIT 500;"
        ),
        (
            "SELECT id, created_at, message, '' AS response_text, intent, "
            "CASE WHEN intent = 'fallback' THEN 1 ELSE 0 END AS is_fallback, "
            "CASE WHEN intent = 'disambiguation' THEN 1 ELSE 0 END AS disambiguated, "
            "'' AS feedback, '' AS route, '' AS data_version "
            "FROM query_logs ORDER BY id DESC LIMIT 500;"
        ),
    )
    last_exc: Exception | None = None
    raw_rows: list[dict[str, Any]] = []
    for sql in queries:
        try:
            raw_rows = _exec_wrangler_sql(sql, db_name=db_name, remote=remote)
            last_exc = None
            break
        except Exception as exc:
            last_exc = exc
    if last_exc is not None:
        raise last_exc
    return [normalize_row(r) for r in raw_rows if isinstance(r, dict)]


def fetch_reports_from_wrangler(db_name: str = "hub-assistente-db", remote: bool = True) -> list[dict[str, Any]]:
    try:
        raw_rows = _exec_wrangler_sql(REPORTS_SQL, db_name=db_name, remote=remote)
    except Exception:
        try:
            raw_rows = _exec_wrangler_sql(
                "SELECT id, created_at, item_section, description, page_path FROM update_reports ORDER BY id DESC LIMIT 300;",
                db_name=db_name,
                remote=remote,
            )
        except Exception:
            return []
    return [normalize_report(r) for r in raw_rows if isinstance(r, dict)]


def compute_priority_radar(
    rows: list[dict[str, Any]],
    reports: list[dict[str, Any]] | None = None,
    days: int | None = 7,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Agrega Q&A logs e relatos por intent/tópico e recorrência na janela recente."""
    ref_now = now or datetime.now(timezone.utc)
    cutoff = (ref_now - timedelta(days=days)) if (days is not None and days > 0) else None

    def within_window(ts: str) -> bool:
        if cutoff is None:
            return True
        dt = parse_iso_timestamp(ts)
        return True if dt is None else dt >= cutoff

    scoped_rows = [r for r in rows if within_window(r.get("created_at", ""))]
    scoped_reports = [r for r in (reports or []) if within_window(r.get("created_at", ""))]

    by_intent: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"intent": "", "total": 0, "fallbacks": 0, "downvotes": 0, "disambiguated": 0, "samples": []}
    )
    for r in scoped_rows:
        key = r.get("intent") or "unknown"
        bucket = by_intent[key]
        bucket["intent"] = key
        bucket["total"] += 1
        if r.get("is_fallback"):
            bucket["fallbacks"] += 1
        if r.get("feedback") == "not-helpful":
            bucket["downvotes"] += 1
        if r.get("disambiguated"):
            bucket["disambiguated"] += 1
        msg = r.get("message", "")
        if msg and msg not in bucket["samples"] and len(bucket["samples"]) < 3:
            bucket["samples"].append(msg)

    top_intents: list[dict[str, Any]] = []
    for bucket in by_intent.values():
        total = bucket["total"] or 1
        down_rate = round((bucket["downvotes"] / total) * 100, 1)
        priority_score = bucket["downvotes"] * 3 + bucket["fallbacks"] * 2 + bucket["disambiguated"]
        if priority_score > 0:
            top_intents.append({
                **bucket,
                "downvote_rate": down_rate,
                "priority_score": priority_score,
            })
    top_intents.sort(key=lambda x: (-x["priority_score"], -x["downvote_rate"], -x["fallbacks"], x["intent"]))

    by_report: dict[tuple[str, str], dict[str, Any]] = defaultdict(
        lambda: {"item_ref": "", "route": "", "count": 0, "reasons": defaultdict(int), "latest": ""}
    )
    for rep in scoped_reports:
        ref = rep.get("item_ref") or rep.get("item_section") or "geral"
        route = rep.get("route") or ""
        b = by_report[(ref.lower(), route)]
        b["item_ref"] = ref
        b["route"] = route
        b["count"] += 1
        chip = rep.get("reason_chip") or "outro"
        b["reasons"][chip] += 1
        if not b["latest"]:
            b["latest"] = rep.get("description", "")

    top_reports = [
        {
            "item_ref": b["item_ref"],
            "route": b["route"],
            "count": b["count"],
            "top_reason": max(b["reasons"].items(), key=lambda kv: kv[1])[0] if b["reasons"] else "",
            "latest": b["latest"],
        }
        for b in by_report.values()
    ]
    top_reports.sort(key=lambda x: (-x["count"], x["item_ref"]))

    return {
        "window_days": days,
        "total_qa": len(scoped_rows),
        "total_fallbacks": sum(1 for r in scoped_rows if r.get("is_fallback")),
        "total_downvotes": sum(1 for r in scoped_rows if r.get("feedback") == "not-helpful"),
        "total_reports": len(scoped_reports),
        "top_intents": top_intents[:8],
        "top_reports": top_reports[:8],
    }


def filter_rows(rows: list[dict[str, Any]], mode: str = "all", query: str = "") -> list[dict[str, Any]]:
    q = query.strip().lower()
    out: list[dict[str, Any]] = []
    for row in rows:
        if mode == "fallback" and not row["is_fallback"]:
            continue
        if mode == "disambiguated" and not row["disambiguated"]:
            continue
        if mode == "downvote" and row["feedback"] != "not-helpful":
            continue
        if q:
            hay = f"{row['message']} {row['response_text']} {row['intent']} {row['created_at']} {row.get('route', '')}".lower()
            if q not in hay:
                continue
        out.append(row)
    return out


def export_markdown(
    rows: list[dict[str, Any]],
    dest: Path,
    reports: list[dict[str, Any]] | None = None,
    days: int | None = 7,
) -> Path:
    radar = compute_priority_radar(rows, reports=reports, days=days)
    win_label = f"últimos {days} dias" if days else "todo o período"
    lines = [
        "# Auditoria Q&A & Radar de Prioridades — Assistente do HUB",
        "",
        f"Janela do Radar: **{win_label}** · Q&A analisadas: **{radar['total_qa']}** · Fallbacks: **{radar['total_fallbacks']}** · 👎: **{radar['total_downvotes']}** · Relatos: **{radar['total_reports']}**",
        "",
        "## Radar de Prioridades",
        "",
    ]
    if radar["top_intents"]:
        lines.append("### Intents com maior taxa de 👎 ou fallback")
        for item in radar["top_intents"]:
            sample_txt = " | ".join(item["samples"])
            lines.append(
                f"- **`{item['intent']}`** — {item['downvotes']} 👎 ({item['downvote_rate']}%), "
                f"{item['fallbacks']} fallback(s), {item['total']} total · Ex.: _{sample_txt}_"
            )
        lines.append("")
    if radar["top_reports"]:
        lines.append("### Itens mais reportados no HUB")
        for rep in radar["top_reports"]:
            lines.append(
                f"- **{rep['item_ref']}** (`{rep['route'] or '/'}`) — {rep['count']} relato(s) · motivo: `{rep['top_reason']}`"
            )
        lines.append("")
    lines.append(f"## Registros Q&A ({len(rows)})")
    lines.append("")
    for row in rows:
        badges = [f"`intent: {row['intent']}`"]
        if row["is_fallback"]:
            badges.append("`FALLBACK`")
        if row["disambiguated"]:
            badges.append("`AMBÍGUA`")
        if row["feedback"] == "helpful":
            badges.append("`👍 Útil`")
        elif row["feedback"] == "not-helpful":
            badges.append("`👎 Problema`")
        lines.append(f"### #{row['id']} · {row['created_at']} · {' '.join(badges)}")
        lines.append("")
        lines.append(f"**Pergunta:** {row['message']}")
        lines.append("")
        answer = row["response_text"] or "_(sem resposta registrada)_"
        lines.append(f"**Resposta gerada:**\n\n> {answer.replace(chr(10), chr(10) + '> ')}")
        lines.append("")
        lines.append("---")
        lines.append("")
    dest.write_text("\n".join(lines), encoding="utf-8")
    return dest


def export_csv(rows: list[dict[str, Any]], dest: Path) -> Path:
    fieldnames = ["id", "created_at", "intent", "is_fallback", "disambiguated", "feedback", "route", "data_version", "message", "response_text"]
    with dest.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for row in rows:
            writer.writerow({k: row.get(k, "") for k in fieldnames})
    return dest


def launch_gui(initial_rows: list[dict[str, Any]], initial_reports: list[dict[str, Any]] | None = None) -> None:
    import tkinter as tk
    from tkinter import filedialog, messagebox

    BG = "#0C0F0D"
    CARD = "#131715"
    HOVER = "#1A201D"
    INPUT = "#0A0D0B"
    BORDER = "#262F2A"
    INK = "#EFF3F1"
    MUTED = "#BFC8C3"
    ACCENT = "#2EA066"
    WARN = "#D49B35"
    DANGER = "#E05A5A"

    root = tk.Tk()
    root.title("Assistente do HUB — Radar de Prioridades & Auditoria Q&A")
    root.geometry("1080x760")
    root.configure(bg=BG)

    state: dict[str, Any] = {
        "rows": list(initial_rows),
        "reports": list(initial_reports or []),
        "filtered": list(initial_rows),
        "mode": "all",
        "days": 7,
        "expanded": set(),
    }

    top = tk.Frame(root, bg=BG, padx=14, pady=10)
    top.pack(fill="x")
    tk.Label(top, text="Radar de Prioridades & Auditoria Q&A · HUB SI", fg=INK, bg=BG, font=("TkDefaultFont", 14, "bold")).pack(side="left")
    count_lbl = tk.Label(top, text="", fg=MUTED, bg=BG, font=("TkDefaultFont", 10))
    count_lbl.pack(side="left", padx=12)

    actions = tk.Frame(top, bg=BG)
    actions.pack(side="right")

    def on_open_file() -> None:
        path_str = filedialog.askopenfilename(
            title="Abrir export JSON ou banco SQLite",
            filetypes=[("JSON / SQLite", "*.json *.sqlite *.db"), ("Todos", "*.*")],
        )
        if not path_str:
            return
        p = Path(path_str)
        try:
            if p.suffix.lower() in {".sqlite", ".db"}:
                state["rows"] = load_rows_from_sqlite(p)
                state["reports"] = load_reports_from_sqlite(p)
            else:
                state["rows"] = load_rows_from_json(p)
                state["reports"] = load_reports_from_json(p)
            state["expanded"].clear()
            refresh()
        except Exception as exc:
            messagebox.showerror("Erro ao carregar", str(exc))

    def on_fetch_d1() -> None:
        try:
            state["rows"] = fetch_rows_from_wrangler(remote=True)
            state["reports"] = fetch_reports_from_wrangler(remote=True)
            state["expanded"].clear()
            refresh()
        except Exception as exc:
            messagebox.showerror("Wrangler D1", f"Não foi possível consultar o D1 remoto:\n{exc}")

    def on_export(kind: str) -> None:
        ext = ".md" if kind == "md" else ".csv"
        dest = filedialog.asksaveasfilename(defaultextension=ext, filetypes=[(kind.upper(), f"*{ext}")])
        if not dest:
            return
        if kind == "md":
            export_markdown(state["filtered"], Path(dest), reports=state["reports"], days=state["days"])
        else:
            export_csv(state["filtered"], Path(dest))
        messagebox.showinfo("Exportado", f"{len(state['filtered'])} registro(s) salvos em:\n{dest}")

    for label, cmd in (
        ("Abrir JSON/SQLite", on_open_file),
        ("Buscar D1 remoto", on_fetch_d1),
        ("Exportar .md", lambda: on_export("md")),
        ("Exportar .csv", lambda: on_export("csv")),
    ):
        tk.Button(actions, text=label, command=cmd, bg=CARD, fg=INK, activebackground=HOVER, activeforeground=INK, relief="flat", bd=1, padx=10, pady=5).pack(side="left", padx=4)

    # Priority Radar panel at top
    radar_box = tk.Frame(root, bg=CARD, highlightbackground=BORDER, highlightthickness=1, padx=12, pady=10)
    radar_box.pack(fill="x", padx=14, pady=(0, 8))
    radar_head = tk.Frame(radar_box, bg=CARD)
    radar_head.pack(fill="x")
    tk.Label(radar_head, text="RADAR DE PRIORIDADES", fg=ACCENT, bg=CARD, font=("TkDefaultFont", 10, "bold")).pack(side="left")
    radar_kpi_lbl = tk.Label(radar_head, text="", fg=MUTED, bg=CARD, font=("TkDefaultFont", 9))
    radar_kpi_lbl.pack(side="left", padx=12)

    win_buttons: dict[Any, tk.Button] = {}
    win_frame = tk.Frame(radar_head, bg=CARD)
    win_frame.pack(side="right")

    def set_window(days_val: int | None) -> None:
        state["days"] = days_val
        refresh()

    for val, lbl in ((7, "7 dias"), (30, "30 dias"), (None, "Tudo")):
        b = tk.Button(win_frame, text=lbl, command=lambda v=val: set_window(v), bg=HOVER, fg=MUTED, relief="flat", padx=8, pady=2)
        b.pack(side="left", padx=2)
        win_buttons[val] = b

    radar_body = tk.Frame(radar_box, bg=CARD)
    radar_body.pack(fill="x", pady=(6, 0))

    bar = tk.Frame(root, bg=BG, padx=14, pady=4)
    bar.pack(fill="x")
    search_var = tk.StringVar()
    search_entry = tk.Entry(bar, textvariable=search_var, bg=INPUT, fg=INK, insertbackground=INK, relief="flat", highlightthickness=1, highlightbackground=BORDER, highlightcolor=ACCENT)
    search_entry.pack(side="left", fill="x", expand=True, ipady=6, padx=(0, 10))

    chip_buttons: dict[str, tk.Button] = {}
    chips_frame = tk.Frame(bar, bg=BG)
    chips_frame.pack(side="right")

    def set_mode(new_mode: str) -> None:
        state["mode"] = new_mode
        refresh()

    for key, label in (("all", "Todos"), ("fallback", "Só fallbacks"), ("disambiguated", "Só ambíguas"), ("downvote", "Só 👎")):
        btn = tk.Button(chips_frame, text=label, command=lambda m=key: set_mode(m), bg=CARD, fg=MUTED, relief="flat", padx=10, pady=5)
        btn.pack(side="left", padx=3)
        chip_buttons[key] = btn

    canvas = tk.Canvas(root, bg=BG, highlightthickness=0)
    scrollbar = tk.Scrollbar(root, orient="vertical", command=canvas.yview)
    cards_frame = tk.Frame(canvas, bg=BG, padx=14, pady=8)
    cards_frame.bind("<Configure>", lambda _: canvas.configure(scrollregion=canvas.bbox("all")))
    window_id = canvas.create_window((0, 0), window=cards_frame, anchor="nw")
    canvas.bind("<Configure>", lambda e: canvas.itemconfigure(window_id, width=e.width))
    canvas.configure(yscrollcommand=scrollbar.set)
    canvas.pack(side="left", fill="both", expand=True)
    scrollbar.pack(side="right", fill="y")

    def toggle_card(row_id: Any) -> None:
        if row_id in state["expanded"]:
            state["expanded"].remove(row_id)
        else:
            state["expanded"].add(row_id)
        refresh()

    def refresh(*_: Any) -> None:
        radar = compute_priority_radar(state["rows"], reports=state["reports"], days=state["days"])
        radar_kpi_lbl.config(
            text=f"Q&A: {radar['total_qa']} · Fallbacks: {radar['total_fallbacks']} · 👎: {radar['total_downvotes']} · Relatos: {radar['total_reports']}"
        )
        for val, b in win_buttons.items():
            active = val == state["days"]
            b.config(bg=ACCENT if active else HOVER, fg="#0C0F0D" if active else MUTED)

        for w in radar_body.winfo_children():
            w.destroy()
        left_col = tk.Frame(radar_body, bg=CARD)
        left_col.pack(side="left", fill="both", expand=True, padx=(0, 8))
        right_col = tk.Frame(radar_body, bg=CARD)
        right_col.pack(side="left", fill="both", expand=True, padx=(8, 0))

        tk.Label(left_col, text="Top Intents (👎 / Fallbacks)", fg=INK, bg=CARD, font=("TkDefaultFont", 9, "bold")).pack(anchor="w")
        if radar["top_intents"]:
            for it in radar["top_intents"][:4]:
                line = f"• {it['intent']}: {it['downvotes']} 👎 ({it['downvote_rate']}%) · {it['fallbacks']} fallback"
                tk.Label(left_col, text=line, fg=WARN if it["downvotes"] else MUTED, bg=CARD, anchor="w").pack(anchor="w")
        else:
            tk.Label(left_col, text="Sem alertas prioritários na janela.", fg=MUTED, bg=CARD).pack(anchor="w")

        tk.Label(right_col, text="Itens Mais Reportados no HUB", fg=INK, bg=CARD, font=("TkDefaultFont", 9, "bold")).pack(anchor="w")
        if radar["top_reports"]:
            for rep in radar["top_reports"][:4]:
                line = f"• {rep['item_ref']} ({rep['route'] or '/'}): {rep['count']}× [{rep['top_reason']}]"
                tk.Label(right_col, text=line, fg=DANGER if rep["count"] >= 3 else MUTED, bg=CARD, anchor="w").pack(anchor="w")
        else:
            tk.Label(right_col, text="Nenhum relato registrado na janela.", fg=MUTED, bg=CARD).pack(anchor="w")

        state["filtered"] = filter_rows(state["rows"], state["mode"], search_var.get())
        count_lbl.config(text=f"{len(state['filtered'])} de {len(state['rows'])} interação(ões)")
        for key, btn in chip_buttons.items():
            active = key == state["mode"]
            btn.config(bg=ACCENT if active else CARD, fg="#0C0F0D" if active else MUTED)

        for widget in cards_frame.winfo_children():
            widget.destroy()

        if not state["filtered"]:
            tk.Label(cards_frame, text="Nenhum registro encontrado com os filtros atuais.", fg=MUTED, bg=BG, pady=30).pack(fill="x")
            return

        for row in state["filtered"][:200]:
            card = tk.Frame(cards_frame, bg=CARD, highlightbackground=BORDER, highlightthickness=1, padx=12, pady=10)
            card.pack(fill="x", pady=5)

            head = tk.Frame(card, bg=CARD)
            head.pack(fill="x")
            meta_txt = f"#{row['id']} · {row['created_at'] or 'sem data'} · intent: {row['intent']}"
            tk.Label(head, text=meta_txt, fg=MUTED, bg=CARD, font=("TkDefaultFont", 9)).pack(side="left")

            if row["is_fallback"]:
                tk.Label(head, text="FALLBACK", fg="#0C0F0D", bg=DANGER, padx=6, pady=1, font=("TkDefaultFont", 8, "bold")).pack(side="left", padx=4)
            if row["disambiguated"]:
                tk.Label(head, text="AMBÍGUA", fg="#0C0F0D", bg=WARN, padx=6, pady=1, font=("TkDefaultFont", 8, "bold")).pack(side="left", padx=4)
            if row["feedback"] == "helpful":
                tk.Label(head, text="👍", fg=ACCENT, bg=CARD, font=("TkDefaultFont", 10, "bold")).pack(side="left", padx=4)
            elif row["feedback"] == "not-helpful":
                tk.Label(head, text="👎", fg=DANGER, bg=CARD, font=("TkDefaultFont", 10, "bold")).pack(side="left", padx=4)

            is_open = row["id"] in state["expanded"]
            tk.Button(
                head,
                text="Recolher ▲" if is_open else "Expandir ▼",
                command=lambda rid=row["id"]: toggle_card(rid),
                bg=HOVER,
                fg=INK,
                relief="flat",
                padx=8,
                pady=2,
            ).pack(side="right")

            tk.Label(card, text=f"Pergunta: {row['message']}", fg=INK, bg=CARD, anchor="w", justify="left", wraplength=960, font=("TkDefaultFont", 10, "bold")).pack(fill="x", pady=(6, 2))

            ans = row["response_text"] or "(sem resposta registrada)"
            preview = ans if is_open else (ans[:180] + ("…" if len(ans) > 180 else ""))
            tk.Label(card, text=f"Resposta: {preview}", fg=MUTED, bg=CARD, anchor="w", justify="left", wraplength=960, font=("TkDefaultFont", 9)).pack(fill="x", pady=(2, 0))

    search_var.trace_add("write", refresh)
    refresh()
    root.mainloop()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Auditor Q&A e Radar de Prioridades do Assistente do HUB (D1 / JSON / SQLite).")
    parser.add_argument("--input", type=Path, help="Arquivo JSON (export wrangler d1) ou banco SQLite local.")
    parser.add_argument("--reports-input", type=Path, help="Arquivo JSON/SQLite opcional com update_reports.")
    parser.add_argument("--remote", action="store_true", help="Busca diretamente no D1 remoto via wrangler.")
    parser.add_argument("--db", default="hub-assistente-db", help="Nome do banco D1 (padrão: hub-assistente-db).")
    parser.add_argument("--days", type=int, default=7, help="Janela em dias para o Radar de Prioridades (0 = tudo).")
    parser.add_argument("--filter", choices=["all", "fallback", "disambiguated", "downvote"], default="all")
    parser.add_argument("--query", "--search", dest="query", default="", help="Busca textual em perguntas e respostas.")
    parser.add_argument("--export-md", type=Path, help="Exporta os registros filtrados para Markdown e sai.")
    parser.add_argument("--export-csv", type=Path, help="Exporta os registros filtrados para CSV e sai.")
    args = parser.parse_args(argv)

    rows: list[dict[str, Any]] = []
    reports: list[dict[str, Any]] = []
    if args.input:
        if args.input.suffix.lower() in {".sqlite", ".db"}:
            rows = load_rows_from_sqlite(args.input)
            reports = load_reports_from_sqlite(args.input)
        else:
            rows = load_rows_from_json(args.input)
            reports = load_reports_from_json(args.input)
    elif args.remote:
        rows = fetch_rows_from_wrangler(db_name=args.db, remote=True)
        reports = fetch_reports_from_wrangler(db_name=args.db, remote=True)

    if args.reports_input:
        reports = (
            load_reports_from_sqlite(args.reports_input)
            if args.reports_input.suffix.lower() in {".sqlite", ".db"}
            else load_reports_from_json(args.reports_input)
        )

    days_val = args.days if args.days and args.days > 0 else None
    filtered = filter_rows(rows, args.filter, args.query)
    if args.export_md or args.export_csv:
        if args.export_md:
            export_markdown(filtered, args.export_md, reports=reports, days=days_val)
            print(f"Markdown exportado ({len(filtered)} registros): {args.export_md}")
        if args.export_csv:
            export_csv(filtered, args.export_csv)
            print(f"CSV exportado ({len(filtered)} registros): {args.export_csv}")
        return 0

    launch_gui(filtered if (args.filter != "all" or args.query) else rows, initial_reports=reports)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
