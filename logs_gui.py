#!/usr/bin/env python3
"""
Assistente do HUB — Auditor de Logs Q&A (D1 / JSON / SQLite)

Uso:
  python3 logs_gui.py                          # Abre interface gráfica (Tkinter)
  python3 logs_gui.py --input export.json      # Carrega export JSON do wrangler d1
  python3 logs_gui.py --input export.json --filter fallback --export-md audit.md
  python3 logs_gui.py --input export.json --query "estagio" --export-csv audit.csv
"""
from __future__ import annotations

import argparse
import csv
import json
import sqlite3
import subprocess
import sys
from pathlib import Path
from typing import Any

QUERY_SQL = (
    "SELECT id, created_at, message, response_text, intent, "
    "COALESCE(is_fallback, 0) AS is_fallback, "
    "COALESCE(disambiguated, 0) AS disambiguated, "
    "COALESCE(feedback, '') AS feedback "
    "FROM query_logs ORDER BY id DESC LIMIT 500;"
)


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
    }


def load_rows_from_json(path: Path) -> list[dict[str, Any]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, list) and data and isinstance(data[0], dict) and "results" in data[0]:
        raw_rows = data[0].get("results") or []
    elif isinstance(data, dict) and isinstance(data.get("results"), list):
        raw_rows = data["results"]
    elif isinstance(data, list):
        raw_rows = data
    else:
        raw_rows = []
    return [normalize_row(r) for r in raw_rows if isinstance(r, dict)]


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
        sql = f"SELECT id, created_at, message, {resp_expr}, intent, {fb_expr}, {dis_expr}, {fdb_expr} FROM query_logs ORDER BY id DESC LIMIT 500"
        return [normalize_row(dict(row)) for row in conn.execute(sql).fetchall()]
    finally:
        conn.close()


def fetch_rows_from_wrangler(db_name: str = "hub-assistente-db", remote: bool = True) -> list[dict[str, Any]]:
    cmd = ["npx", "wrangler", "d1", "execute", db_name, "--json", "--command", QUERY_SQL]
    if remote:
        cmd.insert(4, "--remote")
    out = subprocess.check_output(cmd, text=True, timeout=30)
    data = json.loads(out)
    raw_rows = data[0].get("results", []) if isinstance(data, list) and data else []
    return [normalize_row(r) for r in raw_rows if isinstance(r, dict)]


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
            hay = f"{row['message']} {row['response_text']} {row['intent']} {row['created_at']}".lower()
            if q not in hay:
                continue
        out.append(row)
    return out


def export_markdown(rows: list[dict[str, Any]], dest: Path) -> Path:
    lines = [
        "# Auditoria Q&A — Assistente do HUB",
        "",
        f"Total de registros exportados: **{len(rows)}**",
        "",
    ]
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
        lines.append(f"## #{row['id']} · {row['created_at']} · {' '.join(badges)}")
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
    fieldnames = ["id", "created_at", "intent", "is_fallback", "disambiguated", "feedback", "message", "response_text"]
    with dest.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for row in rows:
            writer.writerow({k: row.get(k, "") for k in fieldnames})
    return dest


def launch_gui(initial_rows: list[dict[str, Any]]) -> None:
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
    root.title("Assistente do HUB — Auditoria Q&A (D1)")
    root.geometry("1040x720")
    root.configure(bg=BG)

    state: dict[str, Any] = {
        "rows": list(initial_rows),
        "filtered": list(initial_rows),
        "mode": "all",
        "expanded": set(),
    }

    top = tk.Frame(root, bg=BG, padx=14, pady=12)
    top.pack(fill="x")
    tk.Label(top, text="Auditoria Q&A · Assistente do HUB", fg=INK, bg=BG, font=("TkDefaultFont", 14, "bold")).pack(side="left")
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
            state["rows"] = load_rows_from_sqlite(p) if p.suffix.lower() in {".sqlite", ".db"} else load_rows_from_json(p)
            state["expanded"].clear()
            refresh()
        except Exception as exc:
            messagebox.showerror("Erro ao carregar", str(exc))

    def on_fetch_d1() -> None:
        try:
            state["rows"] = fetch_rows_from_wrangler(remote=True)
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
            export_markdown(state["filtered"], Path(dest))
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
        for k, btn in chip_buttons.items():
            active = k == state["mode"]
            btn.configure(bg=ACCENT if active else CARD, fg=INK if active else MUTED)
        state["filtered"] = filter_rows(state["rows"], state["mode"], search_var.get())
        count_lbl.configure(text=f"{len(state['filtered'])} de {len(state['rows'])} interações")
        for child in cards_frame.winfo_children():
            child.destroy()
        if not state["filtered"]:
            tk.Label(cards_frame, text="Nenhuma interação corresponde aos filtros atuais.", fg=MUTED, bg=BG, pady=24).pack()
            return
        for row in state["filtered"][:200]:
            card = tk.Frame(cards_frame, bg=CARD, highlightbackground=BORDER, highlightthickness=1, padx=12, pady=10)
            card.pack(fill="x", pady=5)
            head = tk.Frame(card, bg=CARD)
            head.pack(fill="x")
            tk.Label(head, text=f"#{row['id']} · {row['created_at']}", fg=MUTED, bg=CARD, font=("TkDefaultFont", 9)).pack(side="left")
            tk.Label(head, text=f" {row['intent']} ", fg=INK, bg=HOVER, font=("TkDefaultFont", 8, "bold")).pack(side="left", padx=6)
            if row["is_fallback"]:
                tk.Label(head, text=" Fallback ", fg=BG, bg=DANGER, font=("TkDefaultFont", 8, "bold")).pack(side="left", padx=3)
            if row["disambiguated"]:
                tk.Label(head, text=" Ambígua ", fg=BG, bg=WARN, font=("TkDefaultFont", 8, "bold")).pack(side="left", padx=3)
            if row["feedback"] == "helpful":
                tk.Label(head, text=" 👍 ", fg=BG, bg=ACCENT, font=("TkDefaultFont", 8, "bold")).pack(side="left", padx=3)
            elif row["feedback"] == "not-helpful":
                tk.Label(head, text=" 👎 ", fg=INK, bg=DANGER, font=("TkDefaultFont", 8, "bold")).pack(side="left", padx=3)

            expanded = row["id"] in state["expanded"]
            tk.Button(head, text="Ocultar" if expanded else "Expandir", command=lambda rid=row["id"]: toggle_card(rid), bg=HOVER, fg=INK, relief="flat", padx=8, pady=2).pack(side="right")

            tk.Label(card, text=f"Pergunta: {row['message']}", fg=INK, bg=CARD, justify="left", anchor="w", wraplength=940, font=("TkDefaultFont", 10, "bold")).pack(fill="x", pady=(6, 2))
            preview = row["response_text"] if expanded else (row["response_text"][:220] + ("…" if len(row["response_text"]) > 220 else ""))
            tk.Label(card, text=f"Resposta: {preview or '(sem resposta registrada)'}", fg=MUTED, bg=CARD, justify="left", anchor="w", wraplength=940, font=("TkDefaultFont", 9)).pack(fill="x")

    search_var.trace_add("write", refresh)
    refresh()
    root.mainloop()


def main() -> int:
    parser = argparse.ArgumentParser(description="Auditor de logs Q&A do Assistente do HUB (D1)")
    parser.add_argument("--input", type=Path, help="Arquivo JSON (export wrangler) ou SQLite local")
    parser.add_argument("--filter", choices=("all", "fallback", "disambiguated", "downvote"), default="all")
    parser.add_argument("--query", default="", help="Filtro textual em pergunta e resposta")
    parser.add_argument("--export-md", type=Path, help="Exporta registros filtrados para Markdown (.md)")
    parser.add_argument("--export-csv", type=Path, help="Exporta registros filtrados para CSV (.csv)")
    parser.add_argument("--no-gui", action="store_true", help="Executa apenas em modo CLI")
    args = parser.parse_args()

    rows: list[dict[str, Any]] = []
    if args.input and args.input.is_file():
        rows = load_rows_from_sqlite(args.input) if args.input.suffix.lower() in {".sqlite", ".db"} else load_rows_from_json(args.input)

    filtered = filter_rows(rows, args.filter, args.query)
    if args.export_md:
        export_markdown(filtered, args.export_md)
        print(f"Markdown exportado: {args.export_md} ({len(filtered)} registros)")
    if args.export_csv:
        export_csv(filtered, args.export_csv)
        print(f"CSV exportado: {args.export_csv} ({len(filtered)} registros)")
    if args.no_gui or args.export_md or args.export_csv:
        return 0
    launch_gui(rows)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
