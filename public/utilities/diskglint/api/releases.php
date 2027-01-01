<?php
declare(strict_types=1);

require_once dirname(__DIR__, 3) . '/reporting/bootstrap.php';
require_once __DIR__ . '/_releases.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
    header('Allow: GET');
    http_response_code(405);
    echo '{"error":"Method not allowed."}';
    exit;
}

$directory = sys_get_temp_dir() . '/austingarrod-diskglint-' . hash('sha256', __DIR__);
try {
    $result = Diskglint\cachedReleases($directory, time(), 'Diskglint\githubPage');
    if ($result !== null) {
        echo json_encode($result, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
        exit;
    }
} catch (Throwable $error) {
    report_failure('diskglint.releases', [], $error);
}
http_response_code(503);
echo '{"error":"Release information is temporarily unavailable."}';
