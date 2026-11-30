import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const php = process.env.PHP_BINARY || "php";
const info = spawnSync(php, ["-r", "echo json_encode([PHP_VERSION_ID, PHP_BINARY, extension_loaded('pdo_sqlite')]);"],
  { encoding: "utf8" });
const [version, binary, hasSqlite] = info.status === 0 ? JSON.parse(info.stdout) : [0, "", false];
const flags = hasSqlite ? [] : [
  ...(process.platform === "win32" ? ["-d", "extension_dir=" + join(dirname(binary), "ext")] : []),
  "-d", "extension=pdo_sqlite",
];
const script = "server/pokedex-binder/retailer-history.php";
const bootstrap = "require 'public/utilities/pokemon-binder/api/_offers.php';";
const weedle = { set: "base4", number: "100", variant: "normal" };
const woo = { name: "Utopia Collectibles", provider: "woocommerce", host: "booyahs.ca", hosts: ["booyahs.ca"], history: "metadata" };
const row = {
  id: 16780, type: "simple", name: "Weedle Common Base Set 2 100/130 LP",
  permalink: "https://booyahs.ca/product/weedle-common-base-set-2-100-130-lp/", categories: [{ slug: "pokemon-singles" }],
  attributes: [{ name: "Condition", terms: [{ name: "Lightly Played" }] }, { name: "Set", terms: [{ name: "Base Set 2" }] },
    { name: "Rarity", terms: [{ name: "Common" }] }],
  is_in_stock: true, is_on_backorder: false, is_purchasable: true,
  prices: { price: "250", currency_code: "CAD", currency_minor_unit: 2 },
};

function run(program: string, input?: unknown, env = process.env) {
  const code = bootstrap + "$i=json_decode(stream_get_contents(STDIN), true); " + program;
  return JSON.parse(execFileSync(php, [...flags, "-r", code], { input: JSON.stringify(input ?? null), encoding: "utf8", env }));
}

describe.skipIf(version < 80400)("retailer adapters and observation history", () => {
  it("maps a Canadian WooCommerce single through the shared exact matcher, currency and store-link validation", () => {
    const result = run([
      "$target=binder_offer_target('public',$i['target']);",
      "$request=binder_offer_request($i['store'],'search_catalog','ignored',BINDER_OFFER_PROFILE,",
      "['token'=>'private','buyerIp'=>'1.2.3.4'],$target,1);",
      "echo json_encode([$request,binder_offer_rows($target,$i['store'],binder_woo_products($i['rows'],$target),100)]);",
    ].join(" "), { store: woo, target: weedle, rows: [
      row, { ...row, name: "Weedle V Common Base Set 2 100/130 LP" }, { ...row, name: "Weedle Common Base Set 2 100/130 Reverse Holo LP" },
      { ...row, categories: [{ slug: "japanese-pokemon-singles" }] }, { ...row, is_on_backorder: true },
      { ...row, prices: { ...row.prices, currency_code: "USD" } }, { ...row, prices: { ...row.prices, currency_minor_unit: 0 } },
      { ...row, name: "Weedle Common Base Set 2 100/165 LP" }, { ...row, type: "variable" },
      { ...row, name: "Weedle Common Gym Challenge 100/130 LP" },
      { ...row, name: "Weedle Common Base Set 100/130 LP" },
      { ...row, name: "Weedle Common Base Set 2 100/130 NM" },
      { ...row, name: "Weedle Common Base Set 2 100/130 Holo LP", attributes: [...row.attributes,
        { name: "Finish", terms: [{ name: "Normal" }] }] },
      { ...row, name: "Weedle Common Base Set 2 100/130 Reverse Holo Normal LP" },
      { ...row, categories: [...row.categories, { slug: "french-singles" }] },
      { ...row, attributes: [...row.attributes, { name: "Language", terms: [{ name: "French" }, { name: "German" }] }] },
      { ...row, attributes: [...row.attributes, { name: "Condition", terms: [{ name: "Near Mint" }] }] },
      { ...row, permalink: "https://other.example/product/weedle/" }, { ...row, attributes: [] },
    ] });
    expect(result[0].url).toContain("https://booyahs.ca/wp-json/wc/store/v1/products?search=Weedle");
    expect(result[0].headers.join(" ")).not.toMatch(/private|1\.2\.3\.4|Authorization|Shopify-Buyer-IP/);
    expect(result[1]).toEqual([expect.objectContaining({ store: woo.name, condition: "Lightly Played", priceCents: 250, url: row.permalink })]);
  });

  it("keeps verified offers from broad or interrupted Woo searches and leaves unsuccessful searches unavailable", () => {
    const result = run([
      "$host='booyahs.ca'; $target=binder_offer_target('public',$i['target']); $store=binder_offer_stores('Utopia Collectibles')[0];",
      "$runs=[]; foreach (['by-number','earlier-page','no-match','failure'] as $mode) { $calls=[];",
      "$http=static function($stores,$requests) use($i,$mode,&$calls,$host) { $q=$requests[$host]['query']; $calls[]=[$q['search'],$q['page']];",
      "if ($mode==='failure' && count($calls)===2) return [];",
      "$hit=($mode==='by-number' && $q['search']==='100/130' && $q['page']===2) || (in_array($mode,['earlier-page','failure']) && count($calls)===1);",
      "return [$host=>['status'=>200,'checkedAt'=>time(),'pages'=>$q['search']==='100/130'?2:8,'products'=>$hit ? [$i['row']] : []]]; };",
      "$r=binder_offer_fetch([$host=>'card'],'search_catalog','fixture',null,[$host=>$target],http:$http)[$host];",
      "$runs[]=[$calls,$r['incomplete'],$r['products']===null ? null : binder_offer_rows($target,$store,$r['products'],$r['checkedAt'])];",
      "} echo json_encode($runs);",
    ].join(" "), { target: weedle, row });
    for (let index = 0; index < 3; index++) expect(result[index][0]).toEqual([["Weedle", 1], ["Weedle", 2], ["Weedle", 3], ["Weedle", 4], ["100/130", 1], ["100/130", 2]]);
    expect(result.map((entry: [string[], boolean]) => entry[1])).toEqual([true, true, true, true]);
    for (const index of [0, 1, 3]) expect(result[index][2]).toEqual([expect.objectContaining({ priceCents: 250, condition: "Lightly Played" })]);
    expect(result[2][2]).toBeNull();
  });

  it("tracks independent Woo page numbers for padded and unpadded denominators", () => {
    const result = run([
      "$host='booyahs.ca'; $store=binder_offer_stores('Utopia Collectibles')[0];",
      "$target=['set'=>['id'=>'cel25','name'=>'Celebrations','printedTotal'=>25],",
      "'card'=>['name'=>'Pikachu','number'=>'005','variants'=>[['id'=>'holo']]],'variant'=>['id'=>'holo','label'=>'Holo']];",
      "$calls=[]; $http=static function($stores,$requests) use ($i,$host,&$calls) {",
      "$q=$requests[$host]['query']; $search=$q['search']; $page=$q['page']; $calls[]=[$search,$page];",
      "$pages=match($search){'Pikachu'=>9,'5/25'=>1,'5/025'=>3}; $hit=$search==='5/025' && $page===2;",
      "return [$host=>['status'=>200,'checkedAt'=>time(),'pages'=>$pages,'products'=>$hit?[$i]:[]]]; };",
      "$result=binder_offer_fetch([$host=>'Pikachu'],'search_catalog','fixture',null,[$host=>$target],http:$http)[$host];",
      "echo json_encode([$calls,$result['incomplete'],binder_offer_rows($target,$store,$result['products'],$result['checkedAt'])]);",
    ].join(" "), { ...row, name: "Pikachu Holo Rare Celebrations 005/025 NM",
      attributes: [{ name: "Condition", terms: [{ name: "Near Mint" }] }, { name: "Set", terms: [{ name: "Celebrations" }] },
        { name: "Rarity", terms: [{ name: "Holo Rare" }] }] });
    expect(result[0]).toEqual([["Pikachu", 1], ["Pikachu", 2], ["Pikachu", 3], ["Pikachu", 4],
      ["5/25", 1], ["5/025", 1], ["5/025", 2], ["5/025", 3]]);
    expect(result[1]).toBe(true);
    expect(result[2]).toEqual([expect.objectContaining({ condition: "Near Mint", priceCents: 250 })]);
  });

  it("archives qualified and unmatched source data once per observation and restores an independent consistent backup", () => {
    const directory = mkdtempSync(join(tmpdir(), "binder-retailer-history-"));
    const path = join(directory, "history.sqlite");
    const env = { ...process.env, POKEMON_BINDER_RETAILER_ARCHIVE: path };
    const status = (archive: string) => JSON.parse(execFileSync(php, [...flags, script, "status", resolve("public")],
      { encoding: "utf8", env: { ...env, POKEMON_BINDER_RETAILER_ARCHIVE: archive } }));
    const envelope = (products: unknown[], status = "success") => JSON.stringify({
      result: { structuredContent: { products, ucp: { status }, pagination: { count: products.length } } },
    });
    try {
      const source = { title: "Unmatched sealed item", variants: [{ availability: false, originalPrice: 0, unknown: {} }],
        account_id: "private-key", link: "https://shop.example/product/?account_id=private-key", attributes: { arbitrary: "retain this" } };
      const probe = run([
        "$store=BINDER_OFFER_STORES[0]; $idx=0;",
        "foreach ($i['bodies'] as $body) binder_offer_source_response($store,['operation'=>'search_catalog','query'=>'Card',",
        "'headers'=>['Authorization: private-key']],100+$idx++,200,null,$body,[]);",
        "binder_offer_source_response($store,['operation'=>'lookup_catalog','query'=>['id1']],110,503,null,'private-error',[]);",
        "binder_offer_source_response($i['woo'],['operation'=>'products','query'=>['search'=>'Weedle']],111,200,null,'[{\"name\":\"Woo private copy\"}]',[]);",
        "$db=binder_history_connect('public');",
        "$payloads=$db->query('SELECT json_gzip FROM payloads ORDER BY json_bytes DESC')->fetchAll(PDO::FETCH_COLUMN);",
        "echo json_encode([array_map('gzdecode',$payloads),$db->query('SELECT observed_at,outcome FROM observations ORDER BY id')->fetchAll(PDO::FETCH_NUM)]);",
      ].join(" "), { woo, bodies: [envelope([source]), envelope([source]), envelope([{ ...source, title: "Changed" }], "partial"), envelope([]), "not JSON"] }, env);
      expect(probe[0]).toHaveLength(3);
      expect(probe[0].join("")).toContain('"unknown":{}');
      expect(probe[0].join("")).toContain("retain this");
      expect(probe[0].join("")).not.toMatch(/private-key|private-error|Woo private copy/);
      expect(probe[1].map((v: [number, string]) => v[1])).toEqual(["ok", "ok", "partial", "ok", "invalid_response", "http_error", "ok"]);
      expect(probe[1][1][0]).toBe(101);
      const backup = join(directory, "snapshot.sqlite");
      execFileSync(php, [...flags, script, "backup", resolve("public"), backup], { env });
      expect(status(backup)).toEqual(status(path));
      expect(status(backup).observations).toBe(7);
      expect(spawnSync(php, [...flags, script, "backup", resolve("public"), backup], { env }).status).toBe(1);
      expect(spawnSync(php, [...flags, script, "status", resolve("public")],
        { env: { ...env, POKEMON_BINDER_RETAILER_ARCHIVE: resolve("public", "never.sqlite") } }).status).toBe(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reports archive failure to the server operator while preserving the live store response", () => {
    const directory = mkdtempSync(join(tmpdir(), "binder-archive-failure-"));
    const archive = join(directory, "private", "history.sqlite");
    const env = { ...process.env, POKEMON_BINDER_RETAILER_ARCHIVE: archive, TMP: directory, TMPDIR: directory, TEMP: directory };
    const body = JSON.stringify({ result: { structuredContent: { products: [{ title: "Fixture product" }], ucp: { status: "success" } } } });
    const call = bootstrap + "$r=binder_offer_source_response(BINDER_OFFER_STORES[0],['operation'=>'search_catalog','query'=>'private card',"
      + "'headers'=>['Authorization: private-token']],time(),200,null,stream_get_contents(STDIN),[]); echo json_encode($r['products']);";
    try {
      const response = spawnSync(php, [...flags, "-r", call], { input: body, env, encoding: "utf8" });
      expect(response.status).toBe(0);
      expect(JSON.parse(response.stdout)).toEqual([{ title: "Fixture product" }]);
      expect(response.stderr).toContain("retailer history write failed");
      expect(response.stderr).not.toContain("Fixture product");
      const health = run("echo json_encode(binder_history_last_failure('public'));", null, env);
      expect(health).toEqual({ at: expect.stringMatching(/\+00:00$/), host: "store.401games.ca", category: "storage" });
      mkdirSync(dirname(archive));
      const listing = run("require 'public/api/v1/_admin-retailer-history.php'; "
        + "echo json_encode(accounts_admin_history('public',(object)['action'=>'retailer-history']));", null, env);
      expect(listing.summary.lastFailure).toEqual(health);
      expect(listing.rows).toEqual([]);
      expect(readdirSync(dirname(archive))).toEqual([]);
      const updated = run("binder_history_mark_failure('public','booyahs.ca',new PDOException('secret details'));"
        + "echo json_encode(binder_history_last_failure('public'));", null, env);
      expect(updated).toEqual({ at: expect.any(String), host: "booyahs.ca", category: "database" });
      writeFileSync(archive, "invalid SQLite database");
      const unreadable = run("require 'public/api/v1/_admin-retailer-history.php'; try { "
        + "accounts_admin_history('public',(object)['action'=>'retailer-history']); } catch(PDOException $error) { "
        + "echo json_encode(binder_history_last_failure('public')); }", null, env);
      expect(unreadable).toEqual(updated);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("preserves simultaneous storefront and worker observations without duplicating their payload", async () => {
    const directory = mkdtempSync(join(tmpdir(), "binder-retailer-concurrent-"));
    const env = { ...process.env, POKEMON_BINDER_RETAILER_ARCHIVE: join(directory, "history.sqlite") };
    try {
      const program = bootstrap + "$db=binder_history_connect('public'); for($i=0;$i<8;$i++)"
        + "binder_history_record($db,BINDER_OFFER_STORES[0],'search_catalog','same card',time(),200,'ok',(object)['products'=>[]]);";
      const workers = Array.from({ length: 5 }, () => new Promise<void>((done, fail) => {
        execFile(php, [...flags, "-r", program], { env }, error => error ? fail(error) : done());
      }));
      await Promise.all(workers);
      const result = JSON.parse(execFileSync(php, [...flags, script, "status", resolve("public")], { env, encoding: "utf8" }));
      expect(result).toMatchObject({ observations: 40, distinct_payloads: 1 });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("pages and inspects archived observations through a read-only connection, including older records", () => {
    const directory = mkdtempSync(join(tmpdir(), "binder-retailer-admin-"));
    const env = { ...process.env, POKEMON_BINDER_RETAILER_ARCHIVE: join(directory, "history.sqlite"), ACCOUNTS_TEST_DATABASE: "accounts_test_archive" };
    const read = (expression: string, input?: unknown) => run("require 'public/api/v1/_admin-retailer-history.php'; "
      + "echo json_encode(" + expression + ", JSON_THROW_ON_ERROR);", input, env);
    try {
      const list = (values: Record<string, unknown> = {}) => read("accounts_admin_history('public',(object)$i)", { action: "retailer-history", ...values });
      const detail = (id: number) => read("accounts_admin_observation('public',(object)$i)", { action: "retailer-observation", id });
      expect(list().rows).toEqual([]);
      expect(readdirSync(directory)).toEqual([]);
      execFileSync(php, [...flags, "tests/accounts/retailer-history-fixture.php"], { env });
      expect(list().summary.backupCount).toBe(0);
      execFileSync(php, [...flags, script, "rotate-backup", resolve("public")], { env });
      const page = list();
      expect(page.summary.backupCount).toBe(1);
      expect(Number.isFinite(Date.parse(page.summary.lastBackup))).toBe(true);
      expect(page.summary).toMatchObject({ observations: 29, payloads: 1 });
      expect(page.rows).toHaveLength(25);
      expect(list({ before: page.next }).rows).toHaveLength(4);
      expect(list({ from: "2026-07-16", to: "2026-07-16", outcome: "ok", host: "booyahs.ca" }).rows).toHaveLength(1);
      expect(detail(29)).toMatchObject({ httpStatus: 429, retryAfter: "60", payloadJson: null });
      expect(detail(28)).toMatchObject({ historyPolicy: "metadata", payloadJson: null });
      expect(JSON.parse(detail(27).payloadJson).products[0]).toMatchObject({ variants: [{ available: false }], vendorExtension: { customFlag: true } });
      expect(read("(static function(){try { accounts_admin_history_reader('public')->exec('DELETE FROM observations'); }"
        + "catch(PDOException) {return 'read-only';} return 'writable';})()")).toBe("read-only");
      run("binder_history_connect('public')->exec('DROP TABLE observation_details'); echo 'true';", null, env);
      expect(detail(27)).toMatchObject({ historyPolicy: null, retryAfter: null });
      expect(list().summary.observations).toBe(29);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rotates a verified weekday snapshot, skips overlapping jobs, and keeps the last backup after failure", async () => {
    const directory = mkdtempSync(join(tmpdir(), "binder-retailer-rotation-"));
    const env = { ...process.env, POKEMON_BINDER_RETAILER_ARCHIVE: join(directory, "source.sqlite") };
    const observe = () => run("binder_history_record(binder_history_connect('public'),BINDER_OFFER_STORES[0],"
      + "'search_catalog','card',time(),200,'ok',(object)['products'=>[]]);echo 'true';", null, env);
    const rotate = (environment = env) => spawnSync(php, [...flags, script, "rotate-backup", resolve("public")],
      { env: environment, encoding: "utf8" });
    try {
      observe();
      expect(rotate().stdout).toContain("verified");
      const dayFiles = () => readdirSync(directory).filter(name => /^pokemon-binder-retailer-history-(sun|mon|tue|wed|thu|fri|sat)\.sqlite$/.test(name));
      expect(dayFiles()).toHaveLength(1);
      const snapshot = join(directory, dayFiles()[0]);
      const read = () => JSON.parse(execFileSync(php, [...flags, script, "status", resolve("public")], {
        env: { ...env, POKEMON_BINDER_RETAILER_ARCHIVE: snapshot }, encoding: "utf8",
      })).observations;
      expect(read()).toBe(1);
      observe();
      const lockPath = join(directory, "pokemon-binder-retailer-history-backup.lock");
      const holder = spawn(php, ["-r", "$h=fopen($argv[1],'c+');if(!flock($h,LOCK_EX))exit(2);echo 'ready';fflush(STDOUT);fgets(STDIN);", lockPath]);
      const closed = once(holder, "close");
      try {
        await once(holder.stdout, "data");
        expect(rotate().stdout).toContain("already running");
        expect(read()).toBe(1);
      } finally {
        holder.stdin.end("\n");
        await closed;
      }
      expect(rotate().stdout).toContain("verified");
      expect(dayFiles()).toHaveLength(1);
      expect(read()).toBe(2);
      expect(rotate({ ...env, POKEMON_BINDER_RETAILER_ARCHIVE: join(directory, "missing.sqlite") }).status).toBe(1);
      expect(read()).toBe(2);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("returns deferred stores without sending a late wave, and bounds concurrent dispatches", () => {
    const result = run([
      "$queries=[]; for($i=0;$i<9;$i++) $queries['fixture'.$i]='card'; $auth=null; $renewed=false; $waves=[];",
      "$fetch=static function($part) use (&$waves) { $waves[]=count($part); return array_fill_keys(array_keys($part),['status'=>200]); };",
      "$ready=binder_offer_dispatch($queries,'search_catalog','fixture',$auth,$renewed,$fetch,fn()=>null,microtime(true)+10);",
      "$late=binder_offer_dispatch($queries,'search_catalog','fixture',$auth,$renewed,$fetch,fn()=>null,microtime(true)-1);",
      "echo json_encode([$waves,count($ready),count(array_column($late,'retryAt'))]);",
    ].join(" "));
    expect(result).toEqual([[4, 4, 1], 9, 9]);
  });
});
