## HANA-Lens v2026_11_16_01

### Nameserver History — now a faithful 1:1 of the original viewer
The Nameserver History view is now a faithful reproduction of the original `ngx-hana-nameserver-history-viewer`:
- Fixed, KPI-specific line colors matching the original
- Original KPI names (group **Index Server**, "Database Used Memory", "Statements", "Active Versions", etc.)
- Correct units (`MB/s`, `Sec/s`, `req/s`, `stm/s`, `col/s`, `ms`)
- Per-KPI Y-Scale using the original logic (incl. swap minimum scale of 100); percentage values capped at 100% (tooltip shows the real value)
- Max/Average computed as in the original (last line ignored, time-weighted averaging, thousands separator)
- Title line in the format `host - port ( start ~ end )`
- References menu now opens directly below the button (with a dropdown arrow)

### Global search in the menu bar (new)
A search box in the top blue bar searches all structured pages of the active session (HSI pages, Configuration, Topology, Version History). Results are grouped by page with the match highlighted; **double-click** jumps to the page and highlights the hit. Raw trace / runtime-dump data is excluded (it has its own search). The active session name is shown in the placeholder and in the results header, and updates automatically when switching sessions.

### Design
- SAP Horizon is now the single, fixed theme (theme toggle removed)
- FSID session headers use the same dark blue as HSI

### Fixes
- `start.sh` now uses Unix line endings (starts cleanly on macOS/Linux)
