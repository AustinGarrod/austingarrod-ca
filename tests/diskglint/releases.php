<?php
declare(strict_types=1);

require_once dirname(__DIR__, 2) . '/public/utilities/diskglint/api/_releases.php';

use function Diskglint\{cachedReleases, packages, refresh};
use const Diskglint\{DOWNLOADS, FRESH_SECONDS, STALE_SECONDS};

function check(bool $ok, string $message): void
{
    if (!$ok) throw new RuntimeException($message);
}

function release(string $version, bool $mac = false): array
{
    $tag = ($mac ? 'macos-v' : 'v') . $version;
    $base = "Diskglint-$version";
    $files = $mac ? ["$base-macos-universal.zip", "$base-macos-universal.zip.sha256"]
                  : ["$base-windows-x64-setup.exe", "$base-windows-x64-portable.zip", "SHA256SUMS.txt"];
    return [
        'tag_name' => $tag, 'draft' => false, 'prerelease' => false, 'published_at' => '2026-12-31T00:00:00Z',
        'assets' => array_map(static fn($name) => [
            'name' => $name, 'browser_download_url' => DOWNLOADS . "$tag/$name", 'state' => 'uploaded', 'size' => 1234,
        ], $files),
    ];
}

function listing(array $rows, array $headers = []): array
{
    return ['status' => 200, 'headers' => $headers, 'body' => json_encode($rows, JSON_THROW_ON_ERROR)];
}

$windows = release('1.10.0');
$mac = release('1.2.0', true);
$stable = packages([
    $mac, release('1.9.9'), $windows, release('1.0.0', true),
    ['draft' => true] + release('3.0.0'), ['prerelease' => true] + release('3.0.0', true),
    ['published_at' => null] + release('2.0.0'), release('4.0.0-rc.1', true), release('2.0.0+test'),
]);
check($stable['windows']['version'] === '1.10.0' && $stable['macos']['version'] === '1.2.0', 'Select stable versions independently');
check($stable['windows']['download']['bytes'] === 1234, 'Pass through the actual byte count');
check(str_ends_with($stable['windows']['portable']['url'], '/v1.10.0/Diskglint-1.10.0-windows-x64-portable.zip'), 'Windows portable ZIP');
check(str_ends_with($stable['windows']['checksum']['url'], '/v1.10.0/SHA256SUMS.txt'), 'Windows checksum');
check(str_ends_with($stable['macos']['checksum']['url'], '/macos-v1.2.0/Diskglint-1.2.0-macos-universal.zip.sha256'), 'Mac checksum');
foreach ([
    ['size' => 0], ['state' => 'new'], ['name' => 'unrelated.exe'],
    ['browser_download_url' => 'https://example.org/other.exe'],
    ['browser_download_url' => DOWNLOADS . 'v1.0.0/Diskglint-1.10.0-windows-x64-setup.exe'],
] as $invalid) {
    $broken = $windows;
    $broken['assets'][0] = $invalid + $broken['assets'][0];
    check(packages([$broken, release('1.0.0'), $mac]) === ['macos' => $stable['macos']], 'Invalid file must only affect its platform');
}
$limited = $windows;
$limited['assets'] = [$windows['assets'][0]];
check(array_keys(packages([$limited, release('1.0.0')])['windows']) === ['version', 'download'], 'Do not mix optional files across releases');

$now = 1800000000;
$paged = refresh([], $now, static fn($page) => $page === 1
    ? listing([$windows], ['link' => '<next>; rel="next"', 'etag' => 'first'])
    : listing([$mac]));
check(count($paged['packages']) === 2 && $paged['etag'] === null, 'Look on the next page for the other platform');
$directory = sys_get_temp_dir() . '/diskglint-test-' . bin2hex(random_bytes(12));
$unexpected = static fn() => throw new RuntimeException('Unexpected request while cache or retry timer is active');
$failure = static fn() => ['status' => 503, 'headers' => [], 'body' => ''];
try {
    $initial = cachedReleases($directory, $now, static fn() => listing([$mac, $windows], ['etag' => '"first"']));
    check($initial === ['stale' => false] + $stable, 'Cold cache should load both platforms');
    check(cachedReleases($directory, $now + FRESH_SECONDS - 1, $unexpected) === $initial, 'Share the cache across visitors');
    $now += FRESH_SECONDS;
    $revalidated = cachedReleases($directory, $now, static function ($page, $etag) {
        check($page === 1 && $etag === '"first"', 'Revalidate with the previous ETag');
        return ['status' => 304, 'headers' => []];
    });
    check($revalidated === $initial, 'Keep downloads on a 304');
    $now += FRESH_SECONDS;
    $changed = cachedReleases($directory, $now, static fn() => listing([$windows, release('2.0.0', true)]));
    check($changed['windows'] === $stable['windows'] && $changed['macos']['version'] === '2.0.0', 'Independent Mac update');
    $stale = cachedReleases($directory, $now + FRESH_SECONDS, static fn() => [
        'status' => 403, 'headers' => ['x-ratelimit-remaining' => '0', 'x-ratelimit-reset' => (string) ($now + 3000)], 'body' => '',
    ]);
    check($stale === ['stale' => true] + $changed, 'Show the last successful result during a rate limit');
    check(cachedReleases($directory, $now + 2999, $unexpected) === $stale, 'Wait until GitHub resets the quota');
    check(cachedReleases($directory, $now + 3000, static fn() => ['status' => 200, 'headers' => [], 'body' => '{}']) === $stale, 'Malformed responses cannot replace the cache');
    check(cachedReleases($directory, $now + STALE_SECONDS, $failure) === null, 'Do not serve expired links during outages');
    $now += STALE_SECONDS + 301;
    $withdrawn = cachedReleases($directory, $now, static fn() => listing([$mac]));
    check(!isset($withdrawn['windows']) && isset($withdrawn['macos']), 'Drop a withdrawn Windows release after a successful refresh');
    unlink($directory . '/releases.json');
    check(cachedReleases($directory, $now, static fn() => ['status' => 429, 'headers' => ['retry-after' => '600'], 'body' => '']) === null,
        'Cold cache outage falls back to the guide');
    check(cachedReleases($directory, $now + 599, $unexpected) === null, 'Respect Retry-After without prior downloads');
} finally {
    if (is_file($directory . '/releases.json')) unlink($directory . '/releases.json');
    if (is_dir($directory)) rmdir($directory);
}
echo "Diskglint release selection, refresh and fallback checks passed.\n";
