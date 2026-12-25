<?php
declare(strict_types=1);
// Local Playwright fixture only. No network or application database is needed.
if (PHP_SAPI !== 'cli' || !preg_match('/^outdoors-browser-[a-zA-Z0-9_-]{6,20}$/D', $argv[1] ?? '')) exit(2);
$base = dirname(__DIR__, 2);
$root = $base.'/dist';
$dir = $base.'/tmp/'.$argv[1];
if (!is_dir($dir) || is_link($dir) || !is_file($dir.'/fixture')) exit(2);
putenv('OUTDOORS_HOME='.$dir);
require_once $root.'/api/v1/_outdoors.php';
require_once $base.'/server/ontario-outdoors/monitor.php';
$request = json_decode(stream_get_contents(STDIN), false, 64, JSON_THROW_ON_ERROR);
OutdoorsEdition::run($request->activity ?? 'hunting', static function () use ($root, $request) {
    $db = outdoors_store($root, $request->action === 'initialize');
    switch ($request->action) {
        case 'initialize':
            outdoors_initialize($db, $root);
            $before = "Example for a local test\nEarlier text";
            $hash = hash('sha256',$before);
            outdoors_query($db,'INSERT INTO pages(digest,format,payload) VALUES (?,?,?)',[$hash,'text',gzencode($before)]);
            outdoors_query($db,'UPDATE sources SET approved=?,observed=?,pending=0,checked=?,attempted=?',
                [$hash,$hash,time()-50,time()-50]);
            break;
        case 'simulate-change':
            $after = "Example for a local test\nRevised text";
            $row = outdoors_source($db,$root,$request->source ?? 'turkey');
            outdoors_record($db,$row,['format'=>'text','content'=>$after,'hash'=>hash('sha256',$after)],null,time()-1);
            break;
        case 'release':
            echo outdoors_bundle($db, $request->hash);
            exit;
        case 'notice':
            break;
        default:
            echo json_encode(outdoors_admin($root,$request,'browser-fixture'),JSON_THROW_ON_ERROR);
            exit;
    }
    echo json_encode(outdoors_status($db,$root), JSON_THROW_ON_ERROR);
});
