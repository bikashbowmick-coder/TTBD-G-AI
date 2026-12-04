import firebaseConfig from '../../firebase-applet-config.json';

export interface WindowsAgentOptions {
  spreadsheetId: string;
  tabName: string;
  ownerUid: string;
  agentId: string;
  agentName?: string;
}

export function generateWindowsAgentPython(opts: WindowsAgentOptions): string {
  const apiKey = firebaseConfig.apiKey || '';
  const projectId = firebaseConfig.projectId || '';
  const databaseId =
    (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
    'ai-studio-a977ef78-0da0-4f3a-aa47-7b6e1753b047';
  const safeSheetId = opts.spreadsheetId || 'YOUR_GOOGLE_SHEET_ID';
  const safeTab = opts.tabName || 'Sheet1';
  const safeOwnerUid = opts.ownerUid || '';
  const safeAgentId = opts.agentId || 'windows_local_agent_primary';
  const safeAgentName = opts.agentName || 'Windows-Cent-Agent-01';

  return `"""
TTBD-G AI — Windows Local Agent (Python)
Features:
  - Connects via Google Desktop OAuth (credentials.json) OR a 1-hour Dashboard Pairing Code.
  - Sends live heartbeats (CPU, RAM, Cent Browser, status) every 10s to the Web Dashboard.
  - Sends immediate 'offline' status when Windows CMD is closed (CTRL_CLOSE_EVENT / SIGINT / atexit).
  - Polls Dashboard commands (running / paused / stopped) in real time.
  - Reads authorized Google Sheet rows sequentially from Row 2 (Columns A & C:F only).
  - NEVER reads, stores, or transmits Column B (Email Password).
  - Launches Cent Browser with --profile-directory (never bypasses CAPTCHA/OTP/2FA).
"""

import atexit
import base64
import json
import os
import platform
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import psutil
from apscheduler.schedulers.background import BackgroundScheduler
from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError

SCOPES = [
    "openid",
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/userinfo.profile",
    "https://www.googleapis.com/auth/spreadsheets",
    "https://www.googleapis.com/auth/gmail.readonly",
]

FIREBASE_API_KEY = "${apiKey}"
FIREBASE_PROJECT_ID = "${projectId}"
FIRESTORE_DATABASE_ID = "${databaseId}"
OWNER_UID = "${safeOwnerUid}"
AGENT_DOC_ID = "${safeAgentId}"
AGENT_NAME = "${safeAgentName}"

SPREADSHEET_ID = "${safeSheetId}"
TAB_NAME = "${safeTab}"
CHECK_INTERVAL_MINUTES = 30
HEARTBEAT_INTERVAL_SECONDS = 10
ACCOUNT_DELAY_SECONDS = 10
MAX_QUEUE_SIZE = 2
CENT_BROWSER_EXE = r"C:\\Users\\%USERNAME%\\AppData\\Local\\CentBrowser\\Application\\chrome.exe"
PENDING_SYNC_FILE = Path("pending_sync_queue.json")
STATE_FILE = Path("agent_recovery_state.json")
FIREBASE_SESSION_FILE = Path("firebase_session.json")

FIXED_HEADERS = [
    "Email",
    "Email Password",
    "Status",
    "Remarks",
    "Checked Date",
    "Browser Profile Name",
]

START_TIME = time.time()
_SHUTTING_DOWN = False
_FIREBASE_ID_TOKEN = None
_FIREBASE_REFRESH_TOKEN = None
_FIREBASE_EXPIRES_AT = 0.0
_PAIRED_GOOGLE_ACCESS_TOKEN = None
_CURRENT_STATUS = "online"
_CURRENT_ROW = 2
_QUEUE_SIZE = 0
_DOC_EXISTS = None


def save_json(path: Path, data):
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")


def load_json(path: Path, default):
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def format_tab_range(tab_name: str, cell_range: str) -> str:
    escaped = str(tab_name).replace("'", "''")
    return f"'{escaped}'!{cell_range}"


def http_json(url: str, method: str = "GET", payload=None, headers=None, timeout: int = 15):
    req_headers = {"Content-Type": "application/json"}
    if headers:
        req_headers.update(headers)
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8")
        except Exception:
            pass
        raise RuntimeError(f"HTTP {exc.code} on {method} {url}: {err_body or exc.reason}") from exc


def parse_pairing_code(raw_code: str):
    cleaned = raw_code.strip()
    if not cleaned:
        raise ValueError("Empty pairing code.")
    padded = cleaned + ("=" * ((4 - len(cleaned) % 4) % 4))
    decoded = base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")
    obj = json.loads(decoded)
    fb_token = obj.get("f")
    if not fb_token:
        raise ValueError("Invalid pairing code payload.")
    return fb_token, obj.get("g")


def get_google_credentials(token_path: str = "token.json", client_secrets: str = "credentials.json"):
    secrets_path = os.environ.get("GOOGLE_CLIENT_SECRETS", client_secrets)
    creds = None
    if os.path.exists(token_path):
        creds = Credentials.from_authorized_user_file(token_path, SCOPES)
    if creds and creds.expired and creds.refresh_token:
        try:
            creds.refresh(Request())
            Path(token_path).write_text(creds.to_json(), encoding="utf-8")
        except Exception:
            creds = None
    if creds and creds.valid:
        return creds
    if os.path.exists(secrets_path):
        flow = InstalledAppFlow.from_client_secrets_file(secrets_path, SCOPES)
        creds = flow.run_local_server(port=0)
        Path(token_path).write_text(creds.to_json(), encoding="utf-8")
        return creds
    return None


def authenticate_with_pairing_or_oauth():
    global _FIREBASE_ID_TOKEN, _FIREBASE_EXPIRES_AT, _PAIRED_GOOGLE_ACCESS_TOKEN
    google_creds = get_google_credentials()
    if google_creds is not None:
        id_token = authenticate_firebase(google_creds)
        return google_creds, id_token

    print("[INFO] 'credentials.json' was not found in this folder.")
    print("       Option 1: Click 'Get Quick Pair Code' in the Web Dashboard (Local Agent page) and paste it below.")
    print("       Option 2: Place Google Desktop OAuth 'credentials.json' here and restart.")
    code = input("\\nPaste Quick Pair Code (or press Enter to exit): ").strip()
    if not code:
        raise FileNotFoundError("No credentials.json or Quick Pair Code provided.")
    fb_token, g_token = parse_pairing_code(code)
    _FIREBASE_ID_TOKEN = fb_token
    _FIREBASE_EXPIRES_AT = time.time() + 3300
    _PAIRED_GOOGLE_ACCESS_TOKEN = g_token
    paired_creds = Credentials(token=g_token) if g_token else None
    return paired_creds, fb_token


def authenticate_firebase(google_creds) -> str:
    global _FIREBASE_ID_TOKEN, _FIREBASE_REFRESH_TOKEN, _FIREBASE_EXPIRES_AT
    now = time.time()
    if _FIREBASE_ID_TOKEN and now < (_FIREBASE_EXPIRES_AT - 120):
        return _FIREBASE_ID_TOKEN

    if google_creds is None:
        raise RuntimeError("Paired session expired. Generate a new Quick Pair Code in the dashboard.")

    if not _FIREBASE_REFRESH_TOKEN:
        saved = load_json(FIREBASE_SESSION_FILE, {})
        _FIREBASE_REFRESH_TOKEN = saved.get("refreshToken")

    if _FIREBASE_REFRESH_TOKEN:
        try:
            body = urllib.parse.urlencode({
                "grant_type": "refresh_token",
                "refresh_token": _FIREBASE_REFRESH_TOKEN,
            }).encode("utf-8")
            req = urllib.request.Request(
                f"https://securetoken.googleapis.com/v1/token?key={FIREBASE_API_KEY}",
                data=body,
                headers={"Content-Type": "application/x-www-form-urlencoded"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            _FIREBASE_ID_TOKEN = data["id_token"]
            _FIREBASE_REFRESH_TOKEN = data["refresh_token"]
            _FIREBASE_EXPIRES_AT = now + int(data.get("expires_in", 3600))
            save_json(FIREBASE_SESSION_FILE, {"refreshToken": _FIREBASE_REFRESH_TOKEN})
            return _FIREBASE_ID_TOKEN
        except Exception:
            _FIREBASE_REFRESH_TOKEN = None

    if not google_creds.token:
        google_creds.refresh(Request())

    encoded_token = urllib.parse.quote_plus(google_creds.token)
    idp_resp = http_json(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key={FIREBASE_API_KEY}",
        method="POST",
        payload={
            "postBody": f"access_token={encoded_token}&providerId=google.com",
            "requestUri": "http://localhost",
            "returnIdpCredential": True,
            "returnSecureToken": True,
        },
    )
    _FIREBASE_ID_TOKEN = idp_resp["idToken"]
    _FIREBASE_REFRESH_TOKEN = idp_resp.get("refreshToken")
    _FIREBASE_EXPIRES_AT = now + int(idp_resp.get("expiresIn", 3600))
    if _FIREBASE_REFRESH_TOKEN:
        save_json(FIREBASE_SESSION_FILE, {"refreshToken": _FIREBASE_REFRESH_TOKEN})
    return _FIREBASE_ID_TOKEN


def firestore_doc_path() -> str:
    return (
        f"projects/{FIREBASE_PROJECT_ID}/databases/{FIRESTORE_DATABASE_ID}"
        f"/documents/agents/{AGENT_DOC_ID}"
    )


def detect_cent_browser_status(is_running: bool = False) -> str:
    exe = os.path.expandvars(CENT_BROWSER_EXE)
    if not os.path.exists(exe):
        return "missing"
    return "running" if is_running else "ready"


def check_internet_connected() -> bool:
    try:
        socket.create_connection(("firestore.googleapis.com", 443), timeout=3).close()
        return True
    except OSError:
        return False


def fetch_dashboard_agent_state(id_token: str):
    global _DOC_EXISTS
    url = f"https://firestore.googleapis.com/v1/{firestore_doc_path()}"
    try:
        doc = http_json(url, method="GET", headers={"Authorization": f"Bearer {id_token}"})
        _DOC_EXISTS = True
        fields = doc.get("fields", {})
        return fields.get("status", {}).get("stringValue", "online")
    except RuntimeError as exc:
        if "HTTP 404" in str(exc):
            _DOC_EXISTS = False
            return None
        raise


def push_agent_heartbeat(id_token: str, status_override: str = None):
    global _DOC_EXISTS
    status_val = status_override or _CURRENT_STATUS
    if status_val not in ("online", "offline", "running", "paused", "stopped"):
        status_val = "online"

    now_iso = datetime.now(timezone.utc).isoformat()
    cpu_int = max(0, min(100, int(round(psutil.cpu_percent(interval=None)))))
    ram_int = max(0, min(100, int(round(psutil.virtual_memory().percent))))
    running_secs = max(0, int(round(time.time() - START_TIME)))
    hostname = (socket.gethostname() or "WORKSTATION")[:100]
    os_ver = f"{platform.system()} {platform.release()}"[:80] or "Windows"
    internet_str = "connected" if check_internet_connected() else "offline"
    cent_status = detect_cent_browser_status(status_val == "running")

    if _DOC_EXISTS is None:
        try:
            fetch_dashboard_agent_state(id_token)
        except Exception:
            pass

    update_fields = {
        "name": {"stringValue": AGENT_NAME[:100]},
        "hostname": {"stringValue": hostname},
        "osVersion": {"stringValue": os_ver},
        "agentVersion": {"stringValue": "1.1.0"},
        "status": {"stringValue": status_val},
        "centBrowserStatus": {"stringValue": cent_status},
        "internetStatus": {"stringValue": internet_str},
        "cpuPercent": {"integerValue": str(cpu_int)},
        "ramPercent": {"integerValue": str(ram_int)},
        "runningSeconds": {"integerValue": str(running_secs)},
        "activeSheetId": {"stringValue": SPREADSHEET_ID[:128]},
        "currentRow": {"integerValue": str(max(0, int(_CURRENT_ROW)))},
        "queueSize": {"integerValue": str(max(0, min(2, int(_QUEUE_SIZE))))},
        "lastHeartbeatAt": {"stringValue": now_iso},
    }

    if _DOC_EXISTS:
        write_op = {
            "update": {"name": firestore_doc_path(), "fields": update_fields},
            "updateMask": {"fieldPaths": list(update_fields.keys())},
            "updateTransforms": [
                {"fieldPath": "updatedAt", "setToServerValue": "REQUEST_TIME"}
            ],
        }
    else:
        create_fields = {"ownerId": {"stringValue": OWNER_UID}, **update_fields}
        write_op = {
            "update": {"name": firestore_doc_path(), "fields": create_fields},
            "currentDocument": {"exists": False},
            "updateTransforms": [
                {"fieldPath": "createdAt", "setToServerValue": "REQUEST_TIME"},
                {"fieldPath": "updatedAt", "setToServerValue": "REQUEST_TIME"},
            ],
        }

    commit_url = (
        f"https://firestore.googleapis.com/v1/projects/{FIREBASE_PROJECT_ID}"
        f"/databases/{FIRESTORE_DATABASE_ID}/documents:commit"
    )
    http_json(
        commit_url,
        method="POST",
        payload={"writes": [write_op]},
        headers={"Authorization": f"Bearer {id_token}"},
        timeout=10,
    )
    _DOC_EXISTS = True


def send_offline_signal():
    global _SHUTTING_DOWN, _QUEUE_SIZE
    if _SHUTTING_DOWN:
        return
    _SHUTTING_DOWN = True
    _QUEUE_SIZE = 0
    if _FIREBASE_ID_TOKEN:
        try:
            push_agent_heartbeat(_FIREBASE_ID_TOKEN, status_override="offline")
            print("[TTBD-G AI] Sent OFFLINE status to Web Dashboard.")
        except Exception as exc:
            print(f"[TTBD-G AI] Could not send offline status: {exc}")


def register_shutdown_handlers():
    atexit.register(send_offline_signal)

    def _sig_handler(_signum, _frame):
        send_offline_signal()
        sys.exit(0)

    signal.signal(signal.SIGINT, _sig_handler)
    signal.signal(signal.SIGTERM, _sig_handler)

    if os.name == "nt":
        try:
            import ctypes

            HandlerRoutine = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_uint)

            def _win_ctrl_handler(ctrl_type):
                if ctrl_type in (0, 1, 2, 5, 6):
                    send_offline_signal()
                return False

            _win_ctrl_handler._c_ref = HandlerRoutine(_win_ctrl_handler)
            ctypes.windll.kernel32.SetConsoleCtrlHandler(_win_ctrl_handler._c_ref, True)
        except Exception:
            pass


def validate_headers(service, spreadsheet_id: str, tab_name: str) -> bool:
    resp = service.spreadsheets().values().get(
        spreadsheetId=spreadsheet_id,
        range=format_tab_range(tab_name, "A1:F1"),
    ).execute()
    row1 = [str(c).strip() for c in resp.get("values", [[]])[0]]
    return [c.lower() for c in row1[:6]] == [h.lower() for h in FIXED_HEADERS]


def fetch_rows_without_passwords(service, spreadsheet_id: str, tab_name: str):
    resp = service.spreadsheets().values().batchGet(
        spreadsheetId=spreadsheet_id,
        ranges=[
            format_tab_range(tab_name, "A2:A"),
            format_tab_range(tab_name, "C2:F"),
        ],
    ).execute()
    ranges = resp.get("valueRanges", [])
    emails = ranges[0].get("values", []) if len(ranges) > 0 else []
    meta = ranges[1].get("values", []) if len(ranges) > 1 else []
    rows = []
    seen = set()
    for idx in range(max(len(emails), len(meta))):
        email = str(emails[idx][0]).strip() if idx < len(emails) and emails[idx] else ""
        row_meta = meta[idx] if idx < len(meta) else []
        status = str(row_meta[0]).strip() if len(row_meta) > 0 else "Pending"
        remarks = str(row_meta[1]).strip() if len(row_meta) > 1 else ""
        checked_date = str(row_meta[2]).strip() if len(row_meta) > 2 else ""
        profile = str(row_meta[3]).strip() if len(row_meta) > 3 else ""
        if not email:
            continue
        is_dup = email.lower() in seen
        seen.add(email.lower())
        rows.append({
            "row": idx + 2,
            "email": email,
            "status": status or "Pending",
            "remarks": remarks,
            "checked_date": checked_date,
            "profile": profile,
            "is_duplicate": is_dup,
        })
    return rows


def update_sheet_with_retry(service, spreadsheet_id: str, tab_name: str, row_num: int, status: str, remarks: str):
    checked_date = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    body = {"values": [[status, remarks, checked_date]]}
    for attempt in range(5):
        try:
            service.spreadsheets().values().update(
                spreadsheetId=spreadsheet_id,
                range=format_tab_range(tab_name, f"C{row_num}:E{row_num}"),
                valueInputOption="USER_ENTERED",
                body=body,
            ).execute()
            return True
        except HttpError as exc:
            if exc.resp.status in (401, 403):
                print(f"[STOP] Authorization or security limit encountered: {exc}")
                return False
            time.sleep(min(16, 2 ** attempt))
        except Exception:
            time.sleep(min(16, 2 ** attempt))

    queue = load_json(PENDING_SYNC_FILE, [])
    queue.append({
        "row": row_num,
        "status": status,
        "remarks": remarks,
        "checked_date": checked_date,
    })
    save_json(PENDING_SYNC_FILE, queue)
    return False


def flush_offline_queue(service, spreadsheet_id: str, tab_name: str):
    pending = load_json(PENDING_SYNC_FILE, [])
    if not pending:
        return
    remaining = []
    for item in pending:
        ok = update_sheet_with_retry(
            service,
            spreadsheet_id,
            tab_name,
            int(item["row"]),
            item["status"],
            item["remarks"],
        )
        if not ok:
            remaining.append(item)
    save_json(PENDING_SYNC_FILE, remaining)


def launch_cent_browser_profile(profile_name: str):
    exe = os.path.expandvars(CENT_BROWSER_EXE)
    if os.path.exists(exe) and profile_name:
        subprocess.Popen([exe, f"--profile-directory={profile_name}"])


def run_sequential_job(google_creds):
    global _CURRENT_STATUS, _CURRENT_ROW, _QUEUE_SIZE
    if SPREADSHEET_ID == "YOUR_GOOGLE_SHEET_ID":
        print("[INFO] Select an active Google Sheet in the dashboard before starting a sheet run.")
        _CURRENT_STATUS = "online"
        return
    if google_creds is None:
        print("[INFO] Google Sheets OAuth token not present in this session. Add credentials.json or reconnect Workspace before Quick Pairing.")
        _CURRENT_STATUS = "online"
        return

    _CURRENT_STATUS = "running"
    try:
        push_agent_heartbeat(authenticate_firebase(google_creds), status_override="running")
    except Exception:
        pass

    print(f"[{datetime.now().isoformat()}] Starting TTBD-G AI sequential run...")
    sheets = build("sheets", "v4", credentials=google_creds)
    flush_offline_queue(sheets, SPREADSHEET_ID, TAB_NAME)

    if not validate_headers(sheets, SPREADSHEET_ID, TAB_NAME):
        print("[ERROR] Fixed Row 1 headers do not match contract. Halting.")
        _CURRENT_STATUS = "online"
        return

    rows = fetch_rows_without_passwords(sheets, SPREADSHEET_ID, TAB_NAME)
    pending_rows = [r for r in rows if r["status"] in ("Pending", "", "Authorization Required")][:MAX_QUEUE_SIZE]
    _QUEUE_SIZE = len(pending_rows)

    for idx, item in enumerate(pending_rows):
        if _SHUTTING_DOWN or _CURRENT_STATUS in ("paused", "stopped"):
            break
        _CURRENT_ROW = item["row"]
        _QUEUE_SIZE = min(MAX_QUEUE_SIZE, len(pending_rows) - idx)
        if item["is_duplicate"]:
            update_sheet_with_retry(sheets, SPREADSHEET_ID, TAB_NAME, item["row"], "Duplicate - Skipped", "Skipped duplicate row")
        else:
            launch_cent_browser_profile(item["profile"])
            update_sheet_with_retry(sheets, SPREADSHEET_ID, TAB_NAME, item["row"], "Authorization Required", "Awaiting user OAuth/Cent Browser sign-in")
        save_json(STATE_FILE, {"last_row": item["row"], "updated_at": datetime.now(timezone.utc).isoformat()})
        try:
            push_agent_heartbeat(authenticate_firebase(google_creds), status_override="running")
        except Exception:
            pass
        time.sleep(ACCOUNT_DELAY_SECONDS)

    _QUEUE_SIZE = 0
    _CURRENT_STATUS = "online"


def main():
    global _CURRENT_STATUS
    register_shutdown_handlers()
    print("=== TTBD-G AI Windows Local Agent ===")
    print(f"Agent ID: {AGENT_DOC_ID} | Sheet: {SPREADSHEET_ID} ({TAB_NAME})")

    try:
        google_creds, id_token = authenticate_with_pairing_or_oauth()
        push_agent_heartbeat(id_token, status_override="online")
        print("[OK] Connected to TTBD-G AI Web Dashboard! Live heartbeats active every 10s.")
    except Exception as exc:
        print(f"\\n[ERROR] Failed to connect Local Agent: {exc}")
        try:
            input("Press Enter to exit...")
        except EOFError:
            pass
        sys.exit(1)

    scheduler = BackgroundScheduler()
    scheduler.add_job(
        lambda: run_sequential_job(google_creds),
        "interval",
        minutes=CHECK_INTERVAL_MINUTES,
        max_instances=1,
    )
    scheduler.start()

    print("Press Ctrl+C or close this window to disconnect cleanly.")
    try:
        while not _SHUTTING_DOWN:
            try:
                active_token = _FIREBASE_ID_TOKEN if google_creds is None else authenticate_firebase(google_creds)
                remote_status = fetch_dashboard_agent_state(active_token)
                if remote_status == "running" and _CURRENT_STATUS != "running":
                    run_sequential_job(google_creds)
                elif remote_status in ("paused", "stopped"):
                    _CURRENT_STATUS = remote_status
                elif remote_status == "online" and _CURRENT_STATUS in ("paused", "stopped"):
                    _CURRENT_STATUS = "online"
                push_agent_heartbeat(active_token)
            except Exception as loop_err:
                print(f"[WARN] Heartbeat sync warning: {loop_err}")
            time.sleep(HEARTBEAT_INTERVAL_SECONDS)
    except (KeyboardInterrupt, SystemExit):
        pass
    finally:
        scheduler.shutdown(wait=False)
        send_offline_signal()


if __name__ == "__main__":
    main()
`;
}

export function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
