#!/usr/bin/env python3
"""Daily plumbing check for opposite.city (run by .github/workflows/plumbing.yml).

Walks the real paths end to end, against the live network, without any secret:

  band      the band account resolves to its server, and the handle still points back
  takes     the newest takes are listed, and the newest one's audio downloads whole
  door      Bluesky's app-password door (what the Cardputer uses) still answers like a door
  remix     the live XIMEREMIX page opens the newest take and decodes all of it
  signin    the site's OAuth client metadata is served and matches what the pages ask for
  spaces    the band's server answers the spaces calls (so "make the space" can work)
  lexicon   the band space's definition is published and found by DNS (needed before rooms open)
  sdk       whether the spaces / OAuth libraries moved past the versions the bundles use

Writes report.md and exit code 1 if anything FAILED. SKIP means not deployed yet
or not applicable; it never fails the run.
"""
import json, os, sys, time, urllib.request, urllib.error, datetime, asyncio, subprocess

BAND_DID = "did:plc:srqsjbfm2sfyhqvzfyl3as2t"
BAND_HANDLE = "oppositecity.bsky.social"
SITE = os.environ.get("SITE", "https://opposite.city")
PINNED = {"@atproto/lex": "0.8.0", "@atproto/lex-space": "0.1.0", "@atproto/oauth-client-browser": "0.5.20"}
UA = {"User-Agent": "opposite.city plumbing check (github actions)"}

rows = []   # (status, name, detail)
def note(status, name, detail): rows.append((status, name, detail)); print(f"{status:5} {name:8} {detail}", flush=True)

def get(url, raw=False, timeout=60):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        body = r.read()
        return (r.status, dict(r.headers), body) if raw else json.loads(body)

def post(url, body):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={**UA, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try: j = json.loads(e.read() or b"{}")
        except Exception: j = {}
        return e.code, j

def status_of(url, headers=None):
    req = urllib.request.Request(url, headers={**UA, **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return r.status, r.read()[:400]
    except urllib.error.HTTPError as e: return e.code, e.read()[:400]

def check(name):
    def wrap(fn):
        def run(*a):
            try: return fn(*a)
            except Exception as e: note("FAIL", name, f"{type(e).__name__}: {e}"); return None
        return run
    return wrap

@check("band")
def band():
    doc = get(f"https://plc.directory/{BAND_DID}")
    pds = next(s["serviceEndpoint"] for s in doc["service"] if s["id"].endswith("atproto_pds"))
    aka = doc.get("alsoKnownAs", [])
    if f"at://{BAND_HANDLE}" not in aka:
        note("FAIL", "band", f"handle {BAND_HANDLE} is no longer on the account (it says {aka})"); return pds
    did = get(f"https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle={BAND_HANDLE}")["did"]
    if did != BAND_DID: note("FAIL", "band", f"{BAND_HANDLE} now resolves to {did}"); return pds
    note("ok", "band", f"@{BAND_HANDLE} on {pds}")
    return pds

@check("takes")
def takes(pds):
    j = get(f"{pds}/xrpc/com.atproto.repo.listRecords?repo={BAND_DID}&collection=city.opposite.take&limit=5")
    recs = j.get("records", [])
    if not recs: note("FAIL", "takes", "no takes listed"); return None
    v = recs[0]["value"]; blob = v["audio"]; cid = blob["ref"]["$link"]
    st, hd, body = get(f"{pds}/xrpc/com.atproto.sync.getBlob?did={BAND_DID}&cid={cid}", raw=True, timeout=180)
    if len(body) != blob["size"]:
        note("FAIL", "takes", f"newest take's audio came back {len(body)} bytes, record says {blob['size']}"); return None
    made = datetime.datetime.fromisoformat(v["createdAt"].replace("Z", "+00:00"))
    age = (datetime.datetime.now(datetime.timezone.utc) - made).days
    srcs = sorted({r["value"].get("source", "?") for r in recs})
    note("ok", "takes", f"newest {v['createdAt'][:16]} ({age} days ago), from {v.get('source','?')}, "
                        f"{v.get('durationMs',0)//1000}s, audio downloads whole ({blob['size']:,} bytes). "
                        f"last five came from: {', '.join(srcs)}")
    return {"cid": cid, "seconds": v.get("durationMs", 0) / 1000}

@check("door")
def door():
    # A sign-in for an account that cannot exist. The answer must be a refusal from
    # a live door (400/401 with an error), not a missing door (404) or a broken one (5xx).
    code, j = post("https://bsky.social/xrpc/com.atproto.server.createSession",
                   {"identifier": "plumbing-check.invalid", "password": "not-a-password"})
    if code in (400, 401) and j.get("error"):
        note("ok", "door", f"app-password sign-in answers ({code} {j.get('error')}), as the Cardputer needs")
    else:
        note("FAIL", "door", f"app-password sign-in answered {code} {j}: the Cardputer could not post")

async def _remix(take):
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required", "--use-gl=swiftshader"])
        pg = await b.new_page(viewport={"width": 390, "height": 844})
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)[:160]))
        await pg.goto(f"{SITE}/ximeremix/?v={int(time.time())}#{BAND_DID}/{take['cid']}", wait_until="load")
        got = 0
        for _ in range(90):
            got = await pg.evaluate("(typeof buf!=='undefined' && buf) ? buf.duration : 0")
            if got: break
            await pg.wait_for_timeout(1000)
        await b.close()
        return got, errs

@check("remix")
def remix(take):
    if not take: note("SKIP", "remix", "no take to open"); return
    got, errs = asyncio.run(_remix(take))
    if errs: note("FAIL", "remix", "the page threw: " + " | ".join(errs[:3])); return
    if not got: note("FAIL", "remix", "the live page never decoded the newest take (90 s)"); return
    if take["seconds"] and abs(got - take["seconds"]) > max(2, take["seconds"] * 0.02):
        note("FAIL", "remix", f"decoded {got:.1f}s, the take is {take['seconds']:.1f}s"); return
    note("ok", "remix", f"live XIMEREMIX opened the newest take and decoded all {got:.1f}s")

async def _scope():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b = await p.chromium.launch(); pg = await b.new_page()
        await pg.goto(f"{SITE}/oauth/?v={int(time.time())}", wait_until="load"); await pg.wait_for_timeout(1500)
        s = await pg.evaluate("typeof atpOAuth==='undefined' ? null : atpOAuth.SCOPE")
        await b.close(); return s

@check("signin")
def signin():
    url = f"{SITE}/oauth/client-metadata.json"
    code, _ = status_of(url)
    if code == 404: note("SKIP", "signin", "site-wide OAuth not deployed yet (pull request #62)"); return
    m = get(url + f"?v={int(time.time())}")
    if m.get("client_id") != url:
        note("FAIL", "signin", f"client_id is {m.get('client_id')}, must be exactly {url}"); return
    page = asyncio.run(_scope())
    if page != m.get("scope"):
        note("FAIL", "signin", "the scope the pages ask for differs from the client metadata: sign-in will be refused"); return
    for r in m.get("redirect_uris", []):
        c, _ = status_of(r)
        if c != 200: note("FAIL", "signin", f"callback {r} answers {c}"); return
    note("ok", "signin", f"client metadata served, scope matches the pages ({len(m['scope'].split())} parts), callback up")

@check("spaces")
def spaces(pds):
    # Unsigned, a server with spaces refuses for lack of auth; one without says it has no such method.
    code, body = status_of(f"{pds}/xrpc/com.atproto.space.listSpaces?spaceDid={BAND_DID}")
    txt = body.decode("utf-8", "replace")
    if code in (400, 401, 403) and "MethodNotImplemented" not in txt:
        note("ok", "spaces", f"the band's server has spaces (unsigned call refused with {code}, as it should be)")
    elif code in (404, 501) or "MethodNotImplemented" in txt:
        note("FAIL", "spaces", f"the band's server does not offer spaces ({code})")
    else:
        note("FAIL", "spaces", f"unexpected answer {code}: {txt[:120]}")

@check("lexicon")
def lexicon(pds):
    want = "did=" + BAND_DID
    dns = {}
    for name in ["_lexicon.opposite.city", "_lexicon.band.opposite.city"]:
        a = get(f"https://dns.google/resolve?type=TXT&name={name}").get("Answer", [])
        dns[name] = any(want in x.get("data", "") for x in a)
    recs = {n: status_of(f"{pds}/xrpc/com.atproto.repo.getRecord?repo={BAND_DID}&collection=com.atproto.lexicon.schema&rkey={n}")[0] == 200
            for n in ["city.opposite.band", "city.opposite.band.note"]}
    if all(dns.values()) and all(recs.values()):
        note("ok", "lexicon", "the band space's definitions are published and found: rooms can be switched on (SPACES_READY)")
    else:
        miss = [k for k, v in {**dns, **recs}.items() if not v]
        note("SKIP", "lexicon", "rooms wait on: " + ", ".join(miss))

@check("sdk")
def sdk():
    moved = []
    for pkg, pinned in PINNED.items():
        cur = subprocess.run(["npm", "view", pkg, "version"], capture_output=True, text=True, timeout=60).stdout.strip()
        if cur and cur != pinned: moved.append(f"{pkg} {pinned} → {cur}")
    note("ok", "sdk", ("newer than the bundles: " + "; ".join(moved) + " (not urgent; rebuild per scripts/oauth/README.md)")
         if moved else "bundles are on the current library versions")

pds = band()
take = takes(pds) if pds else None
door()
remix(take)
signin()
if pds: spaces(pds); lexicon(pds)
sdk()

failed = [r for r in rows if r[0] == "FAIL"]
stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
with open("report.md", "w") as f:
    f.write(f"# plumbing check, {stamp}\n\n{'ALL GOOD' if not failed else str(len(failed)) + ' FAILED'}\n\n")
    for s, n, d in rows: f.write(f"- **{s}** {n}: {d}\n")
sys.exit(1 if failed else 0)
