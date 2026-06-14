from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path


API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from app.core.config import reload_settings
from app.services.startup_diagnostics import collect_startup_diagnostics


async def main() -> int:
    diagnostics = await collect_startup_diagnostics(settings=reload_settings())
    print(json.dumps(diagnostics.to_dict(), indent=2))
    return 0 if diagnostics.status == "ok" else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
