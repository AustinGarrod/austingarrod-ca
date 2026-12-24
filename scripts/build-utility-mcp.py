"""Bundle Companion rule inputs and assistant installation ZIPs."""
from pathlib import Path
from shutil import copyfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
dist = root / "dist"
data = dist / "api/v1/_mcp-data"
data.mkdir(parents=True, exist_ok=True)
(data / ".htaccess").write_text("Require all denied\n", encoding="ascii")
source = root / "apps/idle-slayer-companion/src/data"
for name in ("companion-reset-rules.json", "wiki-priorities.json"):
    copyfile(source / name, data / name)

vendor = dist / "api/v1/_mcp-vendor"
if vendor.is_dir():
    (vendor / ".htaccess").write_text("Require all denied\n", encoding="ascii")

bundles = dist / "account/assistant-skills"
bundles.mkdir(parents=True, exist_ok=True)


def write_bundle(filename, source, entries):
    with ZipFile(bundles / filename, "w") as archive:
        for path in entries:
            entry = ZipInfo(path, (2026, 1, 1, 0, 0, 0))
            archive.writestr(entry, (source / path).read_bytes(), compress_type=ZIP_DEFLATED)


copyfile(root / "plugins/agent-inbox/skills/agent-inbox/SKILL.md", data / "agent-inbox.md")
for name in ("pokedex-binder", "idle-slayer-companion", "agent-inbox"):
    plugin = root / "plugins" / name
    skill = f"{name}/SKILL.md"
    write_bundle(f"{name}.zip", plugin / "skills", [skill])
    write_bundle(f"{name}-plugin.zip", plugin, [".claude-plugin/plugin.json", ".mcp.json", f"skills/{skill}"])

helper = root / "tmp/inbox-helper"
copyfile(root / "apps/agent-inbox-helper/README.md", helper / "README.md")
launcher = "Pair on Windows.cmd"
(helper / launcher).write_text(
    (root / "apps/agent-inbox-helper" / launcher).read_text(encoding="ascii"), encoding="ascii", newline="\r\n"
)
write_bundle("agent-inbox-helper.zip", helper, ["agent-inbox.cjs", "README.md", launcher])
