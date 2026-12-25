<?php
declare(strict_types=1);
$base = dirname(__DIR__, 2);
$root = $base.'/public';
require_once $root.'/api/v1/_outdoors.php';
require_once $base.'/server/ontario-outdoors/monitor.php';

function insist(bool $test, string $why): void
{
    if (!$test) throw new RuntimeException($why);
}
function rejected(callable $fn, int $status): void
{
    try { $fn(); } catch (AccountsError $e) {
        insist($e->status === $status, 'Wrong response '.$e->getMessage());
        return;
    }
    throw new RuntimeException('Expected rejection.');
}
function observe(string $id, string $text, int $time): array
{
    global $db, $root;
    $row = outdoors_source($db, $root, $id);
    $page = ['format'=>'text','content'=>$text, 'hash'=>hash('sha256',$text)];
    outdoors_record($db, $row, $page, null, $time);
    return outdoors_source($db, $root, $id);
}
function review(string $id, array $changes = [], array $local = []): stdClass
{
    global $db, $root;
    $meta = outdoors_meta($db, $root);
    $row = outdoors_source($db, $root, $id);
    return (object)['id'=>$id, 'action'=>'outdoors-approve', 'verified'=>true, 'changes'=>(object)$changes,
        'previous'=>outdoors_query($db, 'SELECT previous FROM alerts WHERE source=?', [$id])->fetchColumn() ?: null,
        'local'=>(object)$local, 'note'=>'Test-only source comparison', 'approved'=>$row['approved'],
        'observed'=>$row['observed'], 'edition'=>$meta['edition'], 'release'=>$meta['release']];
}
function action(stdClass $body): array
{
    global $root;
    return outdoors_admin($root, $body, 'test-operator');
}
function status(string $id): array
{
    global $db, $root;
    return ((array)outdoors_status($db,$root)['checks'])[$id];
}
$dir = $base.'/tmp/review-'.bin2hex(random_bytes(6));
if (!is_dir(dirname($dir))) mkdir(dirname($dir), 0700, true);
mkdir($dir, 0700);
putenv('OUTDOORS_HOME='.$root);
rejected(fn()=>outdoors_home($root),503);
putenv('OUTDOORS_HOME='.$dir);
// Exercise an actual edition rollover. The archived catalogue retains the
// previous mixed guide so its approvals and corrections can never be carried
// into the new map without a fresh review.
$currentRoot = $root;
$root = $dir.'/previous';
$priorData = $root.'/utilities/ontario-outdoors/data';
mkdir($priorData,0700,true);
copy(dirname(__DIR__,2).'/scripts/ontario-outdoors/legacy-catalog.json', $priorData.'/catalog.json');
foreach (['fishing','hunting','trapping','sources','authorities'] as $name) {
    copy($currentRoot.'/utilities/ontario-outdoors/data/'.$name.'.json', $priorData.'/'.$name.'.json');
}
try {
    $db = outdoors_store($root, true);
    $count = outdoors_initialize($db, $root);
    insist($count >= 1100 && count(outdoors_due($db, time(), 25)) === 25, 'Missing sources');
    $row = outdoors_due($db,time(),1)[0];
    insist($row['priority'] === 0, 'Prioritize province-wide sources');
    insist(!outdoors_valid_url('http://example.com') && !outdoors_valid_url('https://127.0.0.1/')
        && !outdoors_valid_url('https://user@a.ca') && !outdoors_valid_url('file:///tmp/read'), 'Unexpected URL accepted');
    $html = '<main><script>alert(1)</script><h2>Fishing summary</h2><p>'.str_repeat('Rule ', 30)
        .'</p><a href="/order.pdf">Order</a></main>';
    [, $text] = outdoors_clean($html,'text/html; charset=UTF-8');
    insist(!str_contains($text, 'alert') && str_contains($text,'order.pdf'), 'Comparison includes unsafe HTML or omits links');
    insist($text === outdoors_clean('<nav>Date</nav>'.$html,'text/html')[1], 'Navigation should be ignored');
    $session = static fn(string $code) => outdoors_clean(str_replace('Order</a>',
        'Order</a><a href="#collapse_'.$code.'-1111-2222-3333-123456789abc_2">Zones</a>'
        .'<a href="/cdn-cgi/l/email-protection#'.$code.'">Email</a>', $html),'text/html')[1];
    insist($session('12345678')===$session('fedcba98'),'Dynamic page identifiers create false alerts');
    $mail = static fn(string $name) => outdoors_clean(str_replace('/order.pdf',
        'mailto:'.$name.'@example.org', $html), 'text/html')[1];
    insist($mail('&#x63;ity')===$mail('&#99;ity') && $mail('city')!==$mail('county'),
        'Compare authority contacts independently of randomized HTML entity encodings');
    insist($text!==outdoors_clean(str_replace('order.pdf','replacement.pdf',$html),'text/html')[1],
        'Document changes must still be detected');
    try {
        outdoors_clean('<h1>Pardon Our Interruption</h1>'.str_repeat('Blocked ',20),'text/html');
        throw new LogicException('Challenge accepted');
    } catch (RuntimeException $e) {
        insist($e->getMessage()==='unavailable_content','Unexpected challenge result');
    }
    $article = '<main>Visitor information</main><article><h2>Rice Lake</h2>'.str_repeat('Site description. ',9).'No fishing.</article>';
    insist(str_contains(outdoors_clean($article,'text/html')[1], 'No fishing.'), 'Authority article outside main was lost');
    [$address,$mode,$law] = outdoors_publication('https://www.ontario.ca/laws/regulation/980670');
    insist($mode === 'ontario' && str_ends_with($address,'/doc-search/regulation/980670'), 'Use the published law text');
    $entry = ['state'=>'current','alias'=>$law,'title'=>'Test regulation','dateFrom'=>'2026-01-01',
        'content'=>'<p>'.str_repeat('A test section. ',100).'</p>'];
    insist(str_contains(outdoors_publication_text($mode,$law,json_encode($entry),'application/json')[1],
        'A test section.'), 'e-Laws did not return comparison text');
    $entry['state']='revoked';
    try {
        outdoors_publication_text($mode,$law,json_encode($entry),'application/json');
        throw new LogicException('Revoked law accepted');
    } catch (RuntimeException $e) {
        insist($e->getMessage()==='check_consolidation','Unexpected consolidation error');
    }
    $xml='<Regulation xmlns:lims="urn:test" lims:lastAmendedDate="2026-06-12"><Text>Test area</Text></Regulation>';
    insist(str_contains(outdoors_publication_text('canada','test',$xml,'text/plain')[1],'Test area'),'Missing regulatory XML');
    foreach (['SOR-81-401' => 'SOR-81-401', 'C.R.C.%2C_c._1609' => 'C.R.C.,_c._1609'] as $path => $id) {
        [$url, $kind, $law] = outdoors_publication('https://laws-lois.justice.gc.ca/eng/regulations/'.$path.'/FullText.html');
        insist($kind === 'canada' && $law === $id && str_ends_with($url,'/'.$id.'.xml'), 'Wrong federal park law');
    }
    insist(outdoors_publication('https://example.com/laws/regulation/980670')[1]==='page','Unexpected authority');
    [, $mode, $law] = outdoors_publication('https://www.ontarioparks.ca/park/GibsonRiver/alerts');
    $sample = "Alerts\nAlerts and Advisories as of : December 14, 2026\nProhibited Activities\nNo hunting\nTrail closed December 16, 2026.";
    $clean = fn($s) => outdoors_publication_text($mode, $law, $s, 'text/plain')[1];
    insist($clean($sample)===$clean(str_replace('14,','15,',$sample)), 'Park clock caused a false change');
    insist($clean($sample)!==$clean(str_replace('16,','17,',$sample)), 'Park closure date was ignored');
    insist($clean($sample)!==$clean(str_replace('No hunting','Check local rules',$sample)), 'Park restrictions were ignored');
    try {
        outdoors_publication_text('canada','test','<!DOCTYPE Regulation>'.$xml,'text/plain');
        throw new LogicException('Document type accepted');
    } catch (RuntimeException $e) {
        insist($e->getMessage()==='check_consolidation','Unexpected XML error');
    }
    $now = time();
    $id = 'fmz-17';
    $first = observe($id,'first', $now-100);
    insist(status($id)['pending'] && !status($id)['approved'], 'First review must be explicit');
    $blank = review($id);
    $blank->verified = false;
    rejected(fn()=>action($blank),422);
    $initial = action(review($id));
    insist(!status($id)['pending'] && status($id)['approved'], 'Could not approve first observation');
    observe($id,'first',$now-90);
    insist(!status($id)['pending'], 'Unchanged source must stay current');
    $same = outdoors_source($db, $root, $id);
    outdoors_record($db, $same, ['hash'=>$same['observed']], null, $now-85);
    insist(status($id)['checkedAt'] === $now-85, 'Conditional revalidation did not update source time');
    outdoors_record($db, outdoors_source($db,$root,$id), null,'http_503',$now-80);
    insist(status($id)['checkedAt'] === $now-85, 'Failed check extended freshness');
    $changed = observe($id,'renumbered', $now-70);
    $old = review($id);
    observe($id,'first', $now-65);
    insist(status($id)['pending'], 'Reversion must not bypass review');
    outdoors_prune($db);
    $reverted = action((object)['action'=>'outdoors-compare','id'=>$id]);
    insist($reverted['previous']['content']==='renumbered' && $reverted['before']===$reverted['after'],
        'Earlier change must be available for comparison after a reversion');
    $missing = review($id);
    unset($missing->previous);
    rejected(fn()=>action($missing),409);
    rejected(fn()=>action($old),409);
    observe($id,'third', $now-50);
    $comp = action((object)['action'=>'outdoors-compare','id'=>$id]);
    insist($comp['before']['content']==='first' && $comp['after']['content']==='third', 'Missing comparison');
    $zone = array_values(array_filter($comp['rules'],fn($r)=>$r['kind']==='zone'))[0];
    rejected(fn()=>action(review($id,['not-from-fmz-17'=>(object)['limits'=>['C - 1']]])),422);
    rejected(fn()=>action(review($id,[$zone['id']=>(object)['season'=>'changed']])),422);
    rejected(fn()=>action(review($id,[$zone['id']=>(object)['mode'=>'open','season'=>'invalid',
        'windows'=>[['2026-02-30','2026-04-10']]]])),422);
    rejected(fn()=>action(review($id,[],['fake-site'=>[]])),422);
    $fixed = review($id,[$zone['id']=>(object)['limits'=>['Test-only limit']]]);
    $receipt = action($fixed);
    rejected(fn()=>action($fixed),409);
    $release = json_decode(outdoors_bundle($db,$receipt['release']),true);
    insist($release['changes'][$zone['id']]['limits'][0]==='Test-only limit', 'Missing structured change');
    insist(!str_contains(json_encode(outdoors_status($db,$root)),'test-operator'), 'Operator leaked');
    $undo = review($id);
    $undo->action = 'outdoors-rollback';
    $undo->review = $initial['review'];
    rejected(fn()=>action($undo),409);
    $undo->review = $receipt['review'];
    insist(action($undo)['release'] === $initial['release'] && status($id)['pending'], 'Rollback must restore and pause');
    $trapping = observe('trap-guide','New trapping summary',$now-30);
    [$traps,$parks] = outdoors_scope($root,$trapping,['changes'=>[],'local'=>[]]);
    insist(count($traps)===43 && count($parks)===358 && isset($parks['park-quetico']), 'Trapping review lost park or season scope');
    insist(array_unique(array_column($traps,'kind'))===['trap'], 'Unrelated activities in trapping review');
    foreach (['hunt-areas','hunt-season'] as $sharedId) {
        $shared = outdoors_scope($root,outdoors_source($db,$root,$sharedId),['changes'=>[]])[0];
        insist(isset($shared[array_key_first($traps)]) && in_array('hunt',array_column($shared,'kind'),true),
            'Shared wildlife law must allow review of both activities');
    }
    $selectedTrap = array_key_first($traps);
    $localTrap = (object)['activity'=>'trapping','effect'=>'restricted','applies'=>'Test park','text'=>'Test only.'];
    $trapProof = action(review('trap-guide',[$selectedTrap=>(object)['requirements'=>['Check quota.']]],['park-quetico'=>[$localTrap]]));
    $trapData = json_decode(outdoors_bundle($db,$trapProof['release']),true);
    insist($trapData['changes'][$selectedTrap]['requirements']===['Check quota.'] &&
        in_array('trapping',array_column($trapData['local']['park-quetico'],'activity'),true),'Could not publish trapping correction');
    $undoTrap = review('trap-guide');
    $undoTrap->action='outdoors-rollback';
    $undoTrap->review=$trapProof['review'];
    insist(action($undoTrap)['release']===$initial['release'] && status('trap-guide')['pending'], 'Trapping rollback did not pause');
    $local = 'local-park-quetico-1';
    observe($local,'park update',$now-20);
    $record = (object)['activity'=>'fishing','effect'=>'restricted','applies'=>'Whole park','text'=>'Test only.'];
    rejected(fn()=>action(review($local,[],['park-algonquin'=>[$record]])),422);
    $approved = action(review($local,[],['park-quetico'=>[$record]]));
    $localData = json_decode(outdoors_bundle($db,$approved['release']),true);
    $localIds = array_column($localData['local']['park-quetico'],'source');
    insist(in_array($local,$localIds,true) && in_array('protected-areas-act',$localIds,true),
        'Editing one source must preserve restrictions from other sources');
    observe('fmz-1','old',$now-172800);
    rejected(fn()=>action(review('fmz-1')),409);
    $before = outdoors_meta($db, $root);
    outdoors_initialize($db, $root);
    insist($before === outdoors_meta($db,$root), 'Re-running setup discarded approved state');
    $queue = action((object)['action'=>'outdoors-queue']);
    insist(count($queue['items'])===$count && $queue['last']['id']===$approved['review'], 'Queue incomplete');
    $report = outdoors_report($db, $root, $now);
    $required = array_column($queue['items'], 'required', 'id');
    insist(count(array_filter($required))===$report['required'] && $required['order-18']
        && !$required['directory-on-chatham-kent-municipality-of'], 'Queue must separate directory leads from rule sources');
    insist($report['total']===$count && $report['unready']>0 && $report['contactsToCheck']>0,
        'Report must distinguish contacts and sources behind published rules');
    $hold = 'fish-2026-1-507';
    $order = observe('order-18','Zone order test',$now-10);
    $chapter = observe('fmz-18','Zone guide test',$now-10);
    $rules = outdoors_scope($root,$order,['changes'=>[]])[0];
    insist(isset($rules[$hold]['review']) && !isset($rules['fish-2026-1-523']), 'Check the order scope');
    rejected(fn()=>action(review('order-18')),422);
    rejected(fn()=>action(review('order-18',[$hold=>(object)['resolved'=>true]])),422);
    $defer = review('order-18');
    $defer->keepPaused = ['fish-2026-1-523'];
    rejected(fn()=>action($defer),422);
    $defer->keepPaused = [$hold];
    $kept = action($defer);
    $heldBundle = json_decode(outdoors_bundle($db,$kept['release']),true);
    insist(empty($heldBundle['changes'][$hold]['resolved']) && status('order-18')['approved'], 'Deferred entry released');
    $queue = action((object)['action'=>'outdoors-queue']);
    insist(array_column($queue['items'],'held','id')['order-18']===1,'Unresolved entry missing in queue');
    rejected(fn()=>action(review('order-18')),409);
    $change = (object)array_intersect_key($rules[$hold], array_flip(['season','windows','mode','limits','requirements']));
    $change->resolved = true;
    rejected(fn()=>action(review('fmz-18',[$hold=>$change])),422);
    $resolution = action(review('order-18',[$hold=>$change]));
    $corrected = json_decode(outdoors_bundle($db,$resolution['release']),true);
    insist($corrected['changes'][$hold]['resolved'] === true && status('order-18')['approved'],
        'Verified full resolution must travel with the approval');
    $restore=review('order-18');
    $restore->review=$resolution['review'];
    $restore->action='outdoors-rollback';
    $rolled = action($restore);
    insist($rolled['release']===$approved['release'] && status('order-18')['pending'], 'Rollback must reopen conflict');
    $shared = observe('fmz-15','changed shared page',$now-4);
    $other = outdoors_query($db,'SELECT * FROM sources WHERE url=? AND id<>?',[$shared['url'],$shared['id']])->fetch();
    insist($other && $other['observed']===$shared['observed'], 'A shared URL must pause each affected scope');
    action(review('fmz-15'));
    insist(!status('fmz-15')['pending'] && status($other['id'])['pending'], 'Separate approvals required for shared URLs');
    $binary = '%PDF-'.str_repeat("\x00\xfe", OUTDOORS_PART_SIZE+1).'%%EOF';
    [$format,$content]=outdoors_clean($binary,'application/pdf');
    $hash=hash('sha256',$content);
    $page=compact('format','content','hash');
    $pdf='fish-pdf';
    outdoors_record($db,outdoors_source($db,$root,$pdf),$page,null,$now-3);
    $after=action((object)['id'=>$pdf,'action'=>'outdoors-compare'])['after'];
    insist($after['content']===null && $after['parts']===3 && $after['bytes']===strlen($binary),'Large file leaked into comparison');
    $download=(object)['id'=>$pdf,'action'=>'outdoors-file','hash'=>$hash];
    rejected(fn()=>action($download),422);
    $download->part=0;
    $download->id='hunt-pdf';
    rejected(fn()=>action($download),422);
    $download->id=$pdf;
    $actual=hash_init('sha256');
    for ($i=0;$i<$after['parts'];$i++) {
        $download->part=$i;
        hash_update($actual,base64_decode(action($download)['file'],true));
    }
    insist(hash_final($actual)===$hash,'Binary digest mismatch');
    $download->part=3;
    rejected(fn()=>action($download),422);
    observe($pdf,'different document',$now-2);
    outdoors_prune($db);
    insist(outdoors_page($db,$hash)['parts']===3,'Intervening file must survive until reviewed');
    observe($pdf,'next document',$now-1);
    outdoors_prune($db);
    insist(!$db->query('SELECT COUNT(*) FROM document_parts')->fetchColumn(),'Unreferenced file parts remain');
    insist(outdoors_page($db,hash('sha256','third'))['content']==='third', 'Rollback evidence was discarded');
    // Simulate an entire day at half-hour intervals, including failed high priority checks.
    // This is a scheduling test, with no real requests or timing assumptions about the host.
    $db->exec('UPDATE sources SET attempted=NULL, checked=NULL, problem=NULL');
    $start=$now-86400;
    $broken=array_column(outdoors_due($db,$start,18),'id');
    for($step=0; $step<48; $step++){
        $time=$start + 1800*$step;
        $due=outdoors_due($db,$time,60);
        outdoors_transaction($db,function()use($db,$due,$time,$broken){
            foreach($due as $record) {
                $success=!in_array($record['id'],$broken,true);
                outdoors_query($db,'UPDATE sources SET checked=?,attempted=?,problem=? WHERE url=?',
                    [$success?$time:null,$time,$success?null:'unavailable',$record['url']]);
            }
        });
    }
    $report=outdoors_report($db,$root,$now-1);
    insist($report['attemptedToday']===$count && $report['failed']===count($broken), 'Failed sites starved daily checks');
    // Importing a reviewed edition seeds a burst of almost identical check
    // times. Even with a few slow transfers per batch, no URL may age out.
    outdoors_query($db,'UPDATE sources SET attempted=?, checked=?, problem=NULL',[$now,$now]);
    insist(!outdoors_due($db,$now+6*3600,60), 'Fresh launch data was recrawled too soon');
    $calls = [];
    for ($step=1; $step<=96; $step++) {
        $time=$now+$step*1800;
        $batch=array_slice(outdoors_due($db,$time,60),0,50);
        outdoors_transaction($db,function() use ($db,$batch,$time,&$calls) {
            foreach ($batch as $record) {
                $url=$record['url'];
                $calls[$url]=($calls[$url] ?? 0)+1;
                outdoors_query($db,'UPDATE sources SET checked=?, attempted=? WHERE url=?',[$time,$time,$url]);
            }
        });
        $oldest=(int)$db->query('SELECT MIN(checked) FROM sources')->fetchColumn();
        insist($time-$oldest < 86400, 'Clustered checks missed the daily deadline');
    }
    insist(count($calls)===$report['urls'] && min($calls)>=2 && max($calls)<=3, 'Uneven daily rotation');
    $priorRoot = $root;
    $root = $currentRoot;
    rejected(fn() => outdoors_meta($db,$root),503);
    rejected(fn() => outdoors_store($root),503);
    $newPath = $dir.'/review-'.outdoors_data($root,'catalog')['edition'].'.sqlite';
    insist(!file_exists($newPath), 'A reader provisioned the monitor');
    $args = $GLOBALS['argv'];
    $GLOBALS['argv'] = ['sources.php', 'status'];
    rejected(fn() => outdoors_store($root),503);
    $GLOBALS['argv'] = ['sources.php', 'check'];
    // The test guide has outstanding corrections. The transition must stop
    // until the operator reconciles them and the previous bundle is empty.
    rejected(fn() => outdoors_store($root),503);
    insist(!file_exists($newPath), 'Cutover lost unincorporated corrections');
    $previous = outdoors_meta($db,$priorRoot);
    $clean = outdoors_publish($db, $previous['edition'], [], []);
    outdoors_query($db, 'UPDATE monitor SET release=? WHERE id=1', [$clean]);
    unset($db);
    $beforeCutover = hash_file('sha256',$dir.'/review.sqlite');
    $db = outdoors_store($root);
    insist(is_file($newPath) && hash_file('sha256',$dir.'/review.sqlite') === $beforeCutover,
        'The new private queue must preserve the original database');
    insist(!glob($newPath.'.*.part') && !glob($newPath.'.*.part-journal'), 'Monitor staging left temporary files');
    $GLOBALS['argv'] = $args;
    $old = outdoors_store($priorRoot);
    insist(outdoors_meta($old,$priorRoot)['release'] === $clean && outdoors_bundle($old, $previous['release']) !== '',
        'Rollback lost review history');
    unset($old);
    $total = outdoors_initialize($db,$root);
    insist($total === count(outdoors_data($root,'sources')), 'Missing map source registrations');
    $next = outdoors_status($db,$root);
    $checks = (array)$next['checks'];
    insist(!isset($checks['fmz-17']) && !isset($checks['trap-guide']) && !isset($checks['fish-orders']),
        'Retired source scopes must not block WMU checks');
    insist(!$checks['turkey']['approved'] && !$checks['hunt-general']['approved'] &&
        isset($checks['hunt-sunday'],$checks['hunt-tentative']), 'A fresh edition must be reviewed');
    $map = observe('turkey','Hunting review test only',time()-1);
    [$affected] = outdoors_scope($root,$map,['changes'=>[]]);
    insist($affected['hunt-26-turkey-fall-mixed']['methods'] === ['shotgun','muzzle','bow','crossbow'],
        'Missing independent hunting methods');
    insist($affected['hunt-26-none-wild-turkey']['mode'] === 'closed', 'Missing reviewed exclusions');
    rejected(fn()=>outdoors_rule_update((object)['mode'=>'open','season'=>'Test',
        'windows'=>[['2026-10-01','2026-10-02']]],$affected['hunt-26-none-wild-turkey'],$root),422);
    rejected(fn()=>outdoors_local_update([$localTrap],'park-quetico','park-seasons',[],true),422);
    action(review('turkey',['hunt-26-turkey-fall-mixed'=>(object)['limits'=>['Hunting test correction']]]));
    insist(status('turkey')['approved'] && !status('moose')['approved'], 'Map review crossed species scopes');
    $GLOBALS['argv'] = ['sources.php', 'check'];
    $reopened = outdoors_store($root);
    $GLOBALS['argv'] = $args;
    insist(outdoors_meta($reopened,$root) === outdoors_meta($db,$root)
        && ((array)outdoors_status($reopened,$root)['checks'])['turkey']['approved'], 'Repeat check reset review state');
    unset($reopened);
    $affected = outdoors_scope($root,outdoors_source($db,$root,'park-seasons'),['changes'=>[]])[0];
    insist(count($affected) === count(outdoors_data($root,'hunting')['rules']), 'Firearm law must cover hunting rows');
    $required = outdoors_required($root,[]);
    insist(isset($required['hunt-season'],$required['park-seasons'],$required['wmu-data'],$required['turkey']) &&
        !isset($required['trap-guide'],$required['fish-workbook']), 'Hunting required sources');
    // Same deployment and cron, separate immutable catalogues and review stores.
    require_once $root.'/api/v1/_outdoors_check.php';
    $fish = static fn(callable $work) => OutdoorsEdition::run('fishing', $work);
    rejected(fn() => action((object)['action'=>'outdoors-queue','activity'=>'bad']),422);
    rejected(fn() => $fish(fn() => outdoors_store($root)),503);
    insist(OutdoorsEdition::activity() === 'hunting', 'Scope leaked after rejection');
    $stamp = time()-60;
    observe('parks', 'Parks reference', $stamp);
    action(review('parks'));
    $reference = outdoors_source($db,$root,'municipalities');
    $file = str_repeat('PDF', 800000);
    outdoors_record($db, $reference, ['format'=>'pdf','content'=>$file,'hash'=>hash('sha256',$file)], null, $stamp);
    $untouched = hash_file('sha256',$newPath);
    $GLOBALS['argv'] = ['sources.php', 'check'];
    rejected(fn() => $fish(fn() => outdoors_store($root)),503);
    $GLOBALS['lock'] = fopen('php://temp','w+');
    $calls = [];
    $fetch = static function ($source) use (&$calls): array {
        $calls[] = $source['url'];
        $text = 'Test '.$source['url'];
        return ['format'=>'text','content'=>$text, 'hash'=>hash('sha256',$text)];
    };
    outdoors_check_fishing($db, $root, $fetch);
    fclose($GLOBALS['lock']);
    unset($GLOBALS['lock']);
    $GLOBALS['argv'] = $args;
    insist(count(array_unique($calls)) === 6, 'Bounded fishing checks missing');
    $huntUrls = $db->query('SELECT DISTINCT url FROM sources')->fetchAll(PDO::FETCH_COLUMN);
    insist(!array_intersect($calls,$huntUrls), 'The same URL was requested twice');
    $huntStore = $db;
    $fish(function () use ($file,$stamp) {
        global $root, $db;
        $db = outdoors_store($root);
        $checks = (array)outdoors_status($db,$root)['checks'];
        insist(isset($checks['fmz-17'],$checks['fish-pdf-2027']) && !isset($checks['turkey']), 'Incorrect fish registrations');
        insist($checks['parks']['checkedAt'] === $stamp && $checks['parks']['pending']
            && !$checks['parks']['previouslyReviewed'], 'Fishing inherited approval or re-dated a check');
        $doc = outdoors_page($db,hash('sha256',$file));
        insist($doc['parts'] === 2 && $doc['bytes'] === strlen($file), 'Lost shared document parts');
        $compare = static fn(string $id)=>action((object)['action'=>'outdoors-compare','activity'=>'fishing','id'=>$id]);
        $annual = $compare('fish-pdf-2027');
        insist(array_unique(array_column($annual['rules'], 'year')) === [2027], 'Annual source disclosed wrong edition');
        insist(isset($compare('fmz-15')['areas']->{'park-algonquin'}), 'Missing Algonquin review scope');
        $source = observe('fmz-17', 'Revised zone text', time()-1);
        [$rules] = outdoors_scope($root,$source,[]);
        $target = array_values(array_filter($rules,fn($r)=>$r['year']===2027 && $r['kind']==='zone'))[0];
        $change = (object)['season'=>'Fixture','mode'=>'open','windows'=>[['2026-03-01','2026-03-31']]];
        $edit = review('fmz-17',[$target['id']=>$change]);
        $edit->activity = 'fishing';
        rejected(fn() => action($edit),422);
        $change->windows = [['2027-03-01','2027-03-31']];
        $bad = clone $edit;
        $bad->changes = (object)['hunt-26-turkey-fall-mixed'=>$change];
        rejected(fn()=> action($bad),422);
        $bad->activity = 'hunting';
        rejected(fn()=> action($bad),404);
        $result = action($edit);
        $bundle = json_decode(outdoors_bundle($db,$result['release']),true);
        insist(array_keys($bundle['changes']) === [$target['id']], 'Fishing patch escaped its entry');
        rejected(fn()=>action($edit),409);
        $undo = review('fmz-17');
        $undo->activity = 'fishing';
        $undo->action = 'outdoors-rollback';
        $undo->review = $result['review'];
        insist(action($undo)['release'] === $edit->release && status('fmz-17')['pending'], 'Fishing rollback failed');
        $held = outdoors_holds($root,[]);
        insist(count($held['order-18'])===2, 'Unresolved sizes must stay separate by year');
        observe('order-18','Variation order test',time()-1);
        $approve = review('order-18');
        $approve->activity = 'fishing';
        rejected(fn()=>action($approve),422);
        $approve->keepPaused = $held['order-18'];
        action($approve);
        insist(count(array_filter($compare('order-18')['rules'],fn($r)=>isset($r['review']) && empty($r['resolved'])))===2,
            'Review cleared discrepancies without evidence');
    });
    $db = $huntStore;
    unset($huntStore);
    insist(status('turkey')['approved'] && hash_file('sha256',$newPath)===$untouched,
        'Hunting state changed during fishing review');
    echo "Separate hunting and fishing review stores, shared evidence and annual correction boundaries passed.\n";
    echo "Source checks, comparison, scoped edits, freshness, operator audit, daily rotation and rollback passed.\n";
} finally {
    unset($db, $old, $reopened);
    foreach (glob($dir.'/review*.sqlite*') as $file) if (is_file($file)) unlink($file);
    foreach (glob($priorData.'/*.json') as $item) unlink($item);
    rmdir($priorData);
    rmdir(dirname($priorData));
    rmdir(dirname($priorData,2));
    rmdir($dir.'/previous');
    rmdir($dir);
}
