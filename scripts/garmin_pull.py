"""Pull sleep, heart rate, HRV and activities from Garmin Connect into Daily Chunker.

Runs on GitHub Actions every few hours (.github/workflows/garmin.yml). Saves one row per day
(kind 'garmin') through the key-checked database function chunker_log_garmin, so nothing here can
read or change anything else. Only raw numbers are stored; the scores are worked out in the app
(js/scoring.js), so changing a formula re-scores every past day.

Secrets (GitHub → Settings → Secrets and variables → Actions):
  GARMIN_EMAIL, GARMIN_PASSWORD   your Garmin Connect login (used about once a year; after that
                                  saved, encrypted tokens are used)
  CHUNKER_GARMIN_KEY              the key from Daily Chunker → Settings → Garmin
"""

import base64
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

LONDON = ZoneInfo("Europe/London")
ROOT = Path(__file__).resolve().parent.parent


def cloud():
    """Supabase address and public key, from the app's own config (both are public)."""
    src = (ROOT / "js" / "cloud-config.js").read_text()
    url = re.search(r"url:\s*'([^']+)'", src).group(1)
    anon = re.search(r"anonKey:\s*'([^']+)'", src).group(1)
    return url, anon


def rpc(name, **args):
    url, anon = cloud()
    req = urllib.request.Request(
        f"{url}/rest/v1/rpc/{name}",
        data=json.dumps(args).encode(),
        headers={"apikey": anon, "content-type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            body = r.read().decode()
    except urllib.error.HTTPError as e:
        msg = e.read().decode()[:300]
        if "Unknown Garmin key" in msg:
            raise SystemExit("CHUNKER_GARMIN_KEY doesn't match a key made in Daily Chunker. "
                             "Make one in Settings → Garmin and paste it into the GitHub secret.")
        raise SystemExit(f"Daily Chunker said: {msg}")
    return json.loads(body) if body else None


# ---------- tokens: encrypted with a key made from your Chunker key, so the database can't read them
def fernet(key):
    from cryptography.fernet import Fernet

    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(("garmin-tokens:" + key).encode()).digest()))


def load_tokens(key):
    blob = rpc("chunker_garmin_tokens", p_key=key)
    if not blob:
        return None
    try:
        return fernet(key).decrypt(blob.encode()).decode()
    except Exception:
        return None


def seal_tokens(key, tokens):
    return fernet(key).encrypt(tokens.encode()).decode()


# ---------- turning Garmin's answers into small rows
def local(ms):
    """Garmin GMT milliseconds → London 'HH:MM' and minute of the day."""
    if not ms:
        return None, None
    t = datetime.fromtimestamp(ms / 1000, timezone.utc).astimezone(LONDON)
    return t.strftime("%H:%M"), t.hour * 60 + t.minute


def mins(sec):
    return round(sec / 60) if isinstance(sec, (int, float)) else None


def sleep_part(raw):
    """Garmin files a night under the date you woke up."""
    dto = (raw or {}).get("dailySleepDTO") or {}
    if not dto.get("sleepTimeSeconds"):
        return {}
    bed, bed_min = local(dto.get("sleepStartTimestampGMT"))
    wake, wake_min = local(dto.get("sleepEndTimestampGMT"))
    score = (((dto.get("sleepScores") or {}).get("overall")) or {}).get("value")
    s = {
        "total": mins(dto.get("sleepTimeSeconds")),
        "deep": mins(dto.get("deepSleepSeconds")),
        "light": mins(dto.get("lightSleepSeconds")),
        "rem": mins(dto.get("remSleepSeconds")),
        "awake": mins(dto.get("awakeSleepSeconds")),
        "bed": bed,
        "bedMin": bed_min,
        "wake": wake,
        "wakeMin": wake_min,
        "garminScore": score,
        "avgHr": round(dto["avgHeartRate"]) if dto.get("avgHeartRate") else None,
        "stress": round(dto["avgSleepStress"]) if dto.get("avgSleepStress") else None,
    }
    out = {"sleep": {k: v for k, v in s.items() if v is not None}}
    if raw.get("restingHeartRate"):
        out["rhr"] = raw["restingHeartRate"]
    if raw.get("avgOvernightHrv"):
        out["hrv"] = round(raw["avgOvernightHrv"])
    return out


def hrv_part(raw):
    summ = (raw or {}).get("hrvSummary") or {}
    out = {}
    if summ.get("lastNightAvg"):
        out["hrv"] = round(summ["lastNightAvg"])
    if summ.get("weeklyAvg"):
        out["hrvWeek"] = round(summ["weeklyAvg"])
    if summ.get("status"):
        out["hrvStatus"] = summ["status"]  # Garmin's own verdict: BALANCED, UNBALANCED, LOW, POOR
    base = summ.get("baseline") or {}
    if base.get("balancedLow") and base.get("balancedUpper"):
        out["hrvRange"] = [round(base["balancedLow"]), round(base["balancedUpper"])]
    return out


def summary_part(raw):
    """Garmin's daily summary: Body Battery, stress, heart rate."""
    raw = raw or {}
    bb = {k: raw.get(f) for k, f in (
        ("now", "bodyBatteryMostRecentValue"), ("wake", "bodyBatteryAtWakeTime"),
        ("high", "bodyBatteryHighestValue"), ("low", "bodyBatteryLowestValue"),
        ("charged", "bodyBatteryChargedValue"), ("drained", "bodyBatteryDrainedValue"),
    ) if isinstance(raw.get(f), (int, float))}
    out = {"bb": bb} if bb else {}
    for k, f in (("rhr", "restingHeartRate"), ("rhr7", "lastSevenDaysAvgRestingHeartRate"),
                 ("hrMin", "minHeartRate"), ("hrMax", "maxHeartRate"), ("gSteps", "totalSteps")):
        if isinstance(raw.get(f), (int, float)) and raw[f] > 0:
            out[k] = round(raw[f])
    if isinstance(raw.get("averageStressLevel"), (int, float)) and raw["averageStressLevel"] >= 0:
        out["stress"] = round(raw["averageStressLevel"])
    return out


def steps_part(raw):
    """Garmin's steps through the day (15-minute pieces) as running totals: [[minute of day, steps], ...]."""
    pts, total = [], 0
    for p in raw or []:
        n = p.get("steps") if isinstance(p, dict) else None
        end = p.get("endGMT") if isinstance(p, dict) else None
        if not isinstance(n, (int, float)) or not end:
            continue
        try:
            t = datetime.fromisoformat(end.split(".")[0]).replace(tzinfo=timezone.utc).astimezone(LONDON)
        except ValueError:
            continue
        if n <= 0:
            continue
        total += n
        pts.append([min(t.hour * 60 + t.minute or 1440, 1440), int(total)])
    return {"stepsAt": pts[-96:]} if pts else {}


def readiness_part(raw):
    """Garmin's Training Readiness (only some devices have it)."""
    if not isinstance(raw, dict) or not isinstance(raw.get("score"), (int, float)):
        return {}
    r = {"score": round(raw["score"]), "level": raw.get("level"), "note": raw.get("feedbackShort")}
    return {"ready": {k: v for k, v in r.items() if v is not None}}


def hr_part(raw):
    """The day's heart rate as minutes spent in each 5-beat band, e.g. {"120": 14.0}."""
    raw = raw or {}
    out = {}
    if raw.get("restingHeartRate"):
        out["rhr"] = raw["restingHeartRate"]
    if raw.get("maxHeartRate"):
        out["hrMax"] = raw["maxHeartRate"]
    vals = [v for v in (raw.get("heartRateValues") or []) if v and v[1]]
    bands = {}
    for i, (ts, bpm) in enumerate(vals):
        nxt = vals[i + 1][0] if i + 1 < len(vals) else ts + 120000
        gap = min(max((nxt - ts) / 60000, 0), 5)  # minutes this reading stands for (at most 5)
        band = str(int(bpm) // 5 * 5)
        bands[band] = bands.get(band, 0) + gap
    if vals:
        out["hrAvg"] = round(sum(v[1] for v in vals) / len(vals))
    if bands:
        out["hrBands"] = {k: round(v, 1) for k, v in sorted(bands.items(), key=lambda kv: int(kv[0]))}
        out["hrUntil"] = local(vals[-1][0])[0]
    return out


def acts_part(raw):
    acts = []
    for a in raw or []:
        start = (a.get("startTimeLocal") or "")[11:16]
        acts.append({k: v for k, v in {
            "type": ((a.get("activityType") or {}).get("typeKey") or "activity").replace("_", " "),
            "name": a.get("activityName"),
            "start": start or None,
            "min": mins(a.get("duration")),
            "avgHr": round(a["averageHR"]) if a.get("averageHR") else None,
            "maxHr": round(a["maxHR"]) if a.get("maxHR") else None,
            "load": round(a["activityTrainingLoad"]) if a.get("activityTrainingLoad") else None,
        }.items() if v is not None})
    return {"acts": acts}


def safe(fn, *args):
    try:
        return fn(*args)
    except Exception as e:  # one missing piece shouldn't lose the rest of the day
        print(f"  skipped {fn.__name__}: {type(e).__name__}")
        return None


def pull_day(g, d):
    ds = d.isoformat()
    row = {}
    row.update(hr_part(safe(g.get_heart_rates, ds)))
    row.update(sleep_part(safe(g.get_sleep_data, ds)))
    row.update(hrv_part(safe(g.get_hrv_data, ds)))
    row.update(summary_part(safe(g.get_user_summary, ds)))
    row.update(readiness_part(safe(g.get_morning_training_readiness, ds)))
    row.update(steps_part(safe(g.get_steps_data, ds)))
    acts = safe(g.get_activities_by_date, ds, ds)
    if acts is not None:
        row.update(acts_part(acts))
    row["at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    return row


# ---------- signing in
def sign_in(key):
    from garminconnect import Garmin

    tokens = load_tokens(key)
    first = tokens is None
    email, password = os.environ.get("GARMIN_EMAIL"), os.environ.get("GARMIN_PASSWORD")

    def ask_code():
        # Garmin has emailed or texted a code: the app shows a box for it, and we wait up to 10 minutes.
        rpc("chunker_garmin_wait", p_key=key)
        print("Garmin asked for a sign-in code. Type it in Daily Chunker → Settings → Garmin.")
        for _ in range(60):
            time.sleep(10)
            code = rpc("chunker_garmin_code", p_key=key)
            if code:
                return code
        raise SystemExit("No code arrived within 10 minutes. Run the job again when you're ready.")

    g = Garmin(email or None, password or None, prompt_mfa=ask_code)
    if tokens:
        try:
            g.login(tokens)
        except Exception:
            print("Saved tokens no longer work; signing in again.")
            g = Garmin(email or None, password or None, prompt_mfa=ask_code)
            g.login()
            first = True
    else:
        if not email or not password:
            raise SystemExit("Add GARMIN_EMAIL and GARMIN_PASSWORD as GitHub secrets first.")
        g.login()
    return g, first


def main():
    key = os.environ.get("CHUNKER_GARMIN_KEY", "").strip()
    if not key:
        raise SystemExit("Add CHUNKER_GARMIN_KEY as a GitHub secret (Daily Chunker → Settings → Garmin).")
    try:
        g, first = sign_in(key)
    except SystemExit as e:
        if "doesn't match a key" not in str(e):
            rpc("chunker_log_garmin", p_key=key, p_error=str(e)[:300])
        raise
    except Exception as e:
        msg = f"Garmin sign-in failed: {type(e).__name__}: {str(e)[:200]}"
        rpc("chunker_log_garmin", p_key=key, p_error=msg)
        raise SystemExit(msg)

    today = datetime.now(LONDON).date()
    back = int(os.environ.get("DAYS") or 0) or (30 if first else 3)
    days = []
    for i in range(back - 1, -1, -1):
        d = today - timedelta(days=i)
        print(f"Pulling {d}")
        row = pull_day(g, d)
        if any(row.get(k) for k in ("sleep", "rhr", "hrv", "hrBands", "acts", "bb")):  # skip days with nothing
            days.append({"date": d.isoformat(), "data": row})
        time.sleep(0.5)

    sealed = seal_tokens(key, g.client.dumps())
    for i in range(0, len(days), 20):
        print(rpc("chunker_log_garmin", p_key=key, p_days=days[i:i + 20], p_tokens=sealed))


if __name__ == "__main__":
    sys.exit(main())
