<?php
declare(strict_types=1);

namespace Diskglint;

const RELEASES_API = 'https://api.github.com/repos/AustinGarrod/diskglint/releases';
const DOWNLOADS = 'https://github.com/AustinGarrod/diskglint/releases/download/';
const FRESH_SECONDS = 15 * 60;
const STALE_SECONDS = 24 * 60 * 60;

// GitHub's single "latest" release is Windows. Mac builds have their own tags.
function packages(array $releases): array
{
    $selected = [];
    foreach ($releases as $release) {
        $tag = $release['tag_name'] ?? null;
        if (($release['draft'] ?? true) !== false || ($release['prerelease'] ?? true) !== false
            || empty($release['published_at']) || !is_array($release['assets'] ?? null)
            || !is_string($tag) || !preg_match('/^(macos-)?v(\d+\.\d+\.\d+)$/D', $tag, $match)) {
            continue;
        }
        $platform = $match[1] === 'macos-' ? 'macos' : 'windows';
        $version = $match[2];
        if (isset($selected[$platform]) && version_compare($version, $selected[$platform]['version'], '<=')) {
            continue;
        }
        $base = "Diskglint-$version";
        $files = $platform === 'windows' ? [
            "$base-windows-x64-setup.exe" => 'download',
            "$base-windows-x64-portable.zip" => 'portable',
            'SHA256SUMS.txt' => 'checksum',
        ] : [
            "$base-macos-universal.zip" => 'download',
            "$base-macos-universal.zip.sha256" => 'checksum',
        ];
        $package = ['version' => $version];
        foreach ($release['assets'] as $asset) {
            $name = $asset['name'] ?? null;
            $size = $asset['size'] ?? null;
            if (!is_string($name) || !isset($files[$name]) || ($asset['state'] ?? '') !== 'uploaded'
                || !is_int($size) || $size < 1 || ($asset['browser_download_url'] ?? null) !== DOWNLOADS . "$tag/$name") {
                continue;
            }
            $package[$files[$name]] = ['url' => $asset['browser_download_url'], 'bytes' => $size];
        }
        $selected[$platform] = $package;
    }
    // A withdrawn or incomplete build must not silently offer an older installer.
    return array_filter($selected, static fn(array $package): bool => isset($package['download']));
}

function githubPage(int $page, ?string $etag): array
{
    $request = curl_init(RELEASES_API . "?per_page=100&page=$page");
    if (PHP_OS_FAMILY === 'Windows' && defined('CURLSSLOPT_NATIVE_CA')) {
        curl_setopt($request, CURLOPT_SSL_OPTIONS, CURLSSLOPT_NATIVE_CA);
    }
    $headers = ['Accept: application/vnd.github+json', 'X-GitHub-Api-Version: 2026-03-10'];
    if ($etag !== null) $headers[] = 'If-None-Match: ' . $etag;
    $responseHeaders = [];
    curl_setopt_array($request, [
        CURLOPT_USERAGENT => 'AustinGarrod.ca-Diskglint/1.0',
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT_MS => 1200,
        CURLOPT_TIMEOUT_MS => 3000,
        CURLOPT_MAXFILESIZE => 8 * 1024 * 1024,
        CURLOPT_ENCODING => '',
        CURLOPT_HEADERFUNCTION => static function ($handle, string $line) use (&$responseHeaders): int {
            if (str_contains($line, ':')) {
                [$name, $value] = explode(':', $line, 2);
                $responseHeaders[strtolower(trim($name))] = trim($value);
            }
            return strlen($line);
        },
    ]);
    $body = curl_exec($request);
    return [
        'status' => $body === false ? 0 : curl_getinfo($request, CURLINFO_RESPONSE_CODE),
        'headers' => $responseHeaders,
        'body' => $body,
    ];
}

function refresh(array $cache, int $now, callable $fetch): array
{
    $releases = [];
    $etag = $cache['etag'] ?? null;
    // Bound both upstream work and latency if one platform stops publishing.
    for ($page = 1; $page <= 3; $page++) {
        $response = $fetch($page, $page === 1 ? $etag : null);
        $status = $response['status'];
        $headers = $response['headers'];
        if ($status === 304 && $page === 1 && $etag !== null && isset($cache['packages'])) {
            $cache['checkedAt'] = $now;
            $cache['refreshAt'] = $now + FRESH_SECONDS;
            return $cache;
        }
        $rows = $status === 200 ? json_decode($response['body'], true) : null;
        if (!is_array($rows) || !array_is_list($rows) || !str_starts_with(ltrim($response['body']), '[')) {
            // Back off even on a cold cache. GitHub's quota is shared by the hosting IP.
            $cache['refreshAt'] = max(
                $now + 300,
                $now + (int) ($headers['retry-after'] ?? 0),
                ($headers['x-ratelimit-remaining'] ?? '') === '0' ? (int) ($headers['x-ratelimit-reset'] ?? 0) : 0
            );
            return $cache;
        }
        $releases = array_merge($releases, $rows);
        $packages = packages($releases);
        if (count($packages) === 2 || !str_contains($headers['link'] ?? '', 'rel="next"')) break;
    }
    return [
        'checkedAt' => $now,
        'refreshAt' => $now + FRESH_SECONDS,
        // A first-page validator alone cannot revalidate a multi-page result.
        'etag' => $page === 1 ? ($headers['etag'] ?? null) : null,
        'packages' => $packages,
    ];
}

function cachedReleases(string $directory, int $now, callable $fetch): ?array
{
    if (!is_dir($directory) && !@mkdir($directory, 0700, true) && !is_dir($directory)) {
        throw new \RuntimeException('Cannot create release cache.');
    }
    $file = fopen($directory . '/releases.json', 'c+');
    if (!$file || !flock($file, LOCK_EX)) throw new \RuntimeException('Cannot lock release cache.');
    try {
        // Recheck freshness under the lock so simultaneous visits share one refresh.
        $cache = json_decode(stream_get_contents($file), true);
        if (!is_array($cache)) $cache = [];
        if (($cache['refreshAt'] ?? 0) <= $now) {
            $cache = refresh($cache, $now, $fetch);
            $data = json_encode($cache, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
            rewind($file);
            if (!ftruncate($file, 0) || fwrite($file, $data) !== strlen($data) || !fflush($file)) {
                throw new \RuntimeException('Cannot write release cache.');
            }
        }
        $age = $now - ($cache['checkedAt'] ?? 0);
        if ($age >= STALE_SECONDS || !isset($cache['packages'])) return null;
        return ['stale' => $age >= FRESH_SECONDS] + $cache['packages'];
    } finally {
        fclose($file);
    }
}
