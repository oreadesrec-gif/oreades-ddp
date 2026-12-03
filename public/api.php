<?php
// DDP Pocket server: producer access (password), master uploads, share links.
// Storage lives in ./data, which is never served directly by the web server.
declare(strict_types=1);

header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('Content-Type: application/json; charset=utf-8');

const SESSION_DAYS = 30;
const MAX_BYTES = 12 * 1024 * 1024 * 1024; // room for a long 24-bit / 192 kHz album
$DATA = __DIR__ . '/data';
$MASTERS = $DATA . '/masters';

function fail(int $code, string $msg): never { http_response_code($code); echo json_encode(['error' => $msg]); exit; }
function ok(array $v = []): never { echo json_encode($v + ['ok' => true]); exit; }
function body(): array { $j = json_decode(file_get_contents('php://input') ?: '', true); return is_array($j) ? $j : []; }
function post(): void { if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') fail(405, 'POST required'); }
function put_json(string $path, array $v): void {
    $tmp = $path . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (file_put_contents($tmp, json_encode($v), LOCK_EX) === false || !rename($tmp, $path)) fail(500, 'The server could not write its data folder.');
}
function get_json(string $path): ?array { if (!is_file($path)) return null; $j = json_decode((string)file_get_contents($path), true); return is_array($j) ? $j : null; }

if (!is_dir($MASTERS) && !mkdir($MASTERS, 0700, true) && !is_dir($MASTERS)) fail(500, 'The server could not create its data folder.');
if (!is_file($DATA . '/.htaccess')) file_put_contents($DATA . '/.htaccess', "Require all denied\nDeny from all\n");

$config = get_json($DATA . '/config.json');

function session(array $config): string { $exp = time() + SESSION_DAYS * 86400; return $exp . '.' . hash_hmac('sha256', (string)$exp, $config['secret']); }
function authed(?array $config): bool {
    if (!$config) return false;
    $p = explode('.', (string)($_SERVER['HTTP_X_PRODUCER_TOKEN'] ?? ''), 2);
    return count($p) === 2 && ctype_digit($p[0]) && (int)$p[0] > time() && hash_equals(hash_hmac('sha256', $p[0], $config['secret']), $p[1]);
}
function auth(?array $config): void { if (!authed($config)) fail(401, 'Please sign in again.'); }

/** Slow down password guessing: 8 failures per 15 minutes and per address. */
function throttle(string $data, bool $failed): void {
    $path = $data . '/throttle.json';
    $ip = (string)($_SERVER['REMOTE_ADDR'] ?? '?');
    $t = get_json($path) ?? [];
    $now = time();
    foreach ($t as $k => $v) if ($now - $v[1] > 900) unset($t[$k]);
    if (!$failed) { if (($t[$ip][0] ?? 0) >= 8) fail(429, 'Too many attempts. Try again in 15 minutes.'); return; }
    $t[$ip] = [($t[$ip][0] ?? 0) + 1, $t[$ip][1] ?? $now];
    put_json($path, $t);
}
function master_dir(string $masters, string $id): string {
    if (!preg_match('/^[A-Za-z0-9_-]{22}$/', $id)) fail(404, 'This link is not valid.');
    return $masters . '/' . $id;
}
function public_meta(array $m): array {
    return ['id' => $m['id'], 'title' => $m['title'], 'artist' => $m['artist'], 'name' => $m['name'], 'size' => $m['size'],
            'kind' => $m['kind'], 'tracks' => $m['tracks'], 'duration' => $m['duration'], 'created' => $m['created'],
            'streamable' => !empty($m['streamable']), 'ring' => $m['ring'] ?? [],
            'cover' => (int)($m['cover'] ?? 0), 'group' => $m['group'] ?? $m['id'], 'version' => (int)($m['version'] ?? 1)];
}
/** Every finished version of an album, oldest first. */
function versions(string $masters, string $group): array {
    $out = [];
    foreach (glob($masters . '/*/meta.json') ?: [] as $f) {
        $m = get_json($f);
        if ($m && !empty($m['complete']) && ($m['group'] ?? $m['id']) === $group) $out[] = $m;
    }
    usort($out, fn($x, $y) => [(int)($x['version'] ?? 1), $x['created']] <=> [(int)($y['version'] ?? 1), $y['created']]);
    return $out;
}
function image_type(string $bytes): ?string {
    if (strncmp($bytes, "\xFF\xD8\xFF", 3) === 0) return 'image/jpeg';
    if (strncmp($bytes, "\x89PNG\r\n\x1a\n", 8) === 0) return 'image/png';
    if (substr($bytes, 0, 4) === 'RIFF' && substr($bytes, 8, 4) === 'WEBP') return 'image/webp';
    return null;
}
function clean(mixed $s, int $max = 200): string { return mb_substr(trim(preg_replace('/[\x00-\x1f\x7f]/u', '', (string)$s) ?? ''), 0, $max); }
function remove_master(string $dir): void { foreach (glob($dir . '/*') ?: [] as $f) @unlink($f); @rmdir($dir); }

$a = (string)($_GET['a'] ?? '');

switch ($a) {
    case 'status':
        ok(['configured' => $config !== null, 'signedIn' => authed($config)]);

    case 'setup': // only possible while no password exists
        post();
        if ($config !== null) fail(409, 'Producer access is already set up.');
        $pw = (string)(body()['password'] ?? '');
        if (strlen($pw) < 8) fail(400, 'Choose a password of at least 8 characters.');
        $config = ['hash' => password_hash($pw, PASSWORD_DEFAULT), 'secret' => bin2hex(random_bytes(32))];
        put_json($DATA . '/config.json', $config);
        ok(['token' => session($config)]);

    case 'login':
        post();
        if ($config === null) fail(409, 'Producer access is not set up yet.');
        throttle($DATA, false);
        if (!password_verify((string)(body()['password'] ?? ''), $config['hash'])) { throttle($DATA, true); usleep(600000); fail(401, 'Wrong password.'); }
        ok(['token' => session($config)]);

    case 'password':
        post(); auth($config);
        $b = body();
        if (!password_verify((string)($b['old'] ?? ''), $config['hash'])) { usleep(600000); fail(401, 'The current password is wrong.'); }
        if (strlen((string)($b['new'] ?? '')) < 8) fail(400, 'Choose a password of at least 8 characters.');
        // A new secret signs out every other device.
        $config = ['hash' => password_hash((string)$b['new'], PASSWORD_DEFAULT), 'secret' => bin2hex(random_bytes(32))];
        put_json($DATA . '/config.json', $config);
        ok(['token' => session($config)]);

    case 'list':
        auth($config);
        $out = [];
        foreach (glob($MASTERS . '/*/meta.json') ?: [] as $f) {
            $m = get_json($f);
            if (!$m) continue;
            if (empty($m['complete'])) { if (time() - $m['created'] > 86400) remove_master(dirname($f)); continue; }
            $out[] = public_meta($m) + ['feedback' => $m['feedback'] ?? []];
        }
        usort($out, fn($x, $y) => $y['created'] <=> $x['created']);
        ok(['masters' => $out, 'free' => @disk_free_space($DATA) ?: null]);

    case 'upload-start':
        post(); auth($config);
        $b = body();
        $size = (int)($b['size'] ?? 0);
        if ($size <= 0 || $size > MAX_BYTES) fail(400, 'This file is empty or too large.');
        $id = rtrim(strtr(base64_encode(random_bytes(16)), '+/', '-_'), '=');
        $dir = master_dir($MASTERS, $id);
        if (!mkdir($dir, 0700)) fail(500, 'The server could not store the master.');
        // A new version of an album already shared: same link for the artist.
        $group = $id; $version = 1; $prev = null;
        if (!empty($b['group'])) {
            $pm = get_json(master_dir($MASTERS, (string)$b['group']) . '/meta.json');
            if (!$pm || empty($pm['complete'])) fail(404, 'The album to add a version to no longer exists.');
            $group = $pm['group'] ?? $pm['id'];
            $all = versions($MASTERS, $group);
            $prev = end($all) ?: $pm;
            $version = (int)($prev['version'] ?? 1) + 1;
        }
        if ($prev && !empty($prev['cover']) && is_file($MASTERS . '/' . $prev['id'] . '/cover')) copy($MASTERS . '/' . $prev['id'] . '/cover', $dir . '/cover');
        put_json($dir . '/meta.json', [
            'group' => $group, 'version' => $version, 'cover' => $prev && is_file($dir . '/cover') ? time() : 0,
            'id' => $id, 'title' => clean($b['title'] ?? '') ?: 'Untitled master', 'artist' => clean($b['artist'] ?? ''),
            'name' => clean(basename((string)($b['name'] ?? 'master.zip')), 120) ?: 'master.zip', 'size' => $size,
            'kind' => ($b['kind'] ?? '') === 'file' ? 'file' : 'ddp', 'tracks' => (int)($b['tracks'] ?? 0),
            'duration' => (float)($b['duration'] ?? 0), 'created' => time(), 'complete' => false,
            // Small outline of the album (peak per slice), to draw its disc in lists.
            'ring' => array_map(fn($v) => max(0, min(255, (int)$v)), array_slice(is_array($b['ring'] ?? null) ? $b['ring'] : [], 0, 160)),
        ]);
        touch($dir . '/blob');
        ok(['id' => $id]);

    case 'upload-chunk':
        post(); auth($config);
        $dir = master_dir($MASTERS, (string)($_GET['id'] ?? ''));
        $m = get_json($dir . '/meta.json');
        if (!$m || !empty($m['complete'])) fail(404, 'Unknown upload.');
        $part = ($_GET['part'] ?? '') === 'manifest' ? 'manifest' : 'blob';
        if (!is_file($dir . '/' . $part)) touch($dir . '/' . $part);
        clearstatcache();
        $have = (int)filesize($dir . '/' . $part);
        if ((int)($_GET['offset'] ?? -1) !== $have) fail(409, 'Upload out of sequence.');
        $in = fopen('php://input', 'rb'); $out = fopen($dir . '/' . $part, 'ab');
        $n = $in && $out ? stream_copy_to_stream($in, $out) : false;
        if ($out) fclose($out);
        if ($n === false || $n === 0) fail(400, 'Empty chunk: the server may be limiting upload size.');
        if ($have + $n > ($part === 'blob' ? $m['size'] : 64 * 1024 * 1024)) { remove_master($dir); fail(400, 'The upload is larger than announced.'); }
        ok(['received' => $have + $n]);

    case 'upload-finish':
        post(); auth($config);
        $dir = master_dir($MASTERS, (string)($_GET['id'] ?? ''));
        $m = get_json($dir . '/meta.json');
        if (!$m) fail(404, 'Unknown upload.');
        clearstatcache();
        if ((int)filesize($dir . '/blob') !== (int)$m['size']) fail(400, 'The upload is incomplete.');
        $m['complete'] = true;
        $m['streamable'] = is_file($dir . '/manifest') && filesize($dir . '/manifest') > 0;
        put_json($dir . '/meta.json', $m);
        ok(['master' => public_meta($m)]);

    case 'cover': // the album picture, for every version of the album
        post(); auth($config);
        $dir = master_dir($MASTERS, (string)($_GET['id'] ?? ''));
        $m = get_json($dir . '/meta.json');
        if (!$m) fail(404, 'This album no longer exists.');
        $bytes = (string)file_get_contents('php://input', false, null, 0, 3 * 1024 * 1024 + 1);
        if (isset($_GET['remove'])) $bytes = '';
        if (strlen($bytes) > 3 * 1024 * 1024) fail(400, 'This picture is too large.');
        if ($bytes !== '' && image_type($bytes) === null) fail(400, 'Use a JPEG, PNG or WebP picture.');
        $all = versions($MASTERS, $m['group'] ?? $m['id']);
        if (!$all) $all = [$m];
        foreach ($all as $v) {
            $d = $MASTERS . '/' . $v['id'];
            if ($bytes === '') { @unlink($d . '/cover'); $v['cover'] = 0; }
            else { file_put_contents($d . '/cover', $bytes, LOCK_EX); $v['cover'] = time(); }
            put_json($d . '/meta.json', $v);
        }
        ok();

    case 'delete':
        post(); auth($config);
        $dir = master_dir($MASTERS, (string)(body()['id'] ?? ''));
        if (!is_dir($dir)) fail(404, 'This master no longer exists.');
        remove_master($dir);
        ok();

    case 'feedback': // public: the artist's verdict, sent from the share link
        post();
        $b = body();
        $dir = master_dir($MASTERS, (string)($b['m'] ?? ''));
        $m = get_json($dir . '/meta.json');
        if (!$m || empty($m['complete'])) fail(404, 'This link is no longer available.');
        $status = (string)($b['status'] ?? '');
        if (!in_array($status, ['approved', 'changes'], true)) fail(400, 'Unknown answer.');
        $name = clean($b['name'] ?? '', 80);
        $message = mb_substr(trim(preg_replace('/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u', '', (string)($b['message'] ?? '')) ?? ''), 0, 4000);
        if ($name === '') fail(400, 'Please enter your name.');
        // Comments pinned on the timeline: a position in seconds and a short text.
        $notes = [];
        foreach (array_slice(is_array($b['notes'] ?? null) ? $b['notes'] : [], 0, 60) as $n) {
            if (!is_array($n)) continue;
            $text = mb_substr(trim(preg_replace('/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u', '', (string)($n['text'] ?? '')) ?? ''), 0, 600);
            $t = (float)($n['t'] ?? -1);
            if ($text !== '' && $t >= 0 && $t < 360000) $notes[] = ['t' => round($t, 2), 'text' => $text];
        }
        if ($status === 'changes' && $message === '' && !$notes) fail(400, 'Please describe the changes you need.');
        $fb = $m['feedback'] ?? [];
        $recent = array_filter($fb, fn($f) => time() - $f['at'] < 3600);
        if (count($recent) >= 10) fail(429, 'Too many messages in a short time. Try again later.');
        $fb[] = ['status' => $status, 'name' => $name, 'message' => $message, 'notes' => $notes, 'at' => time()];
        $m['feedback'] = array_slice($fb, -50);
        put_json($dir . '/meta.json', $m);
        ok();

    case 'resolve': // the studio ticks a timeline comment as dealt with (or not)
        post(); auth($config);
        $b = body();
        $dir = master_dir($MASTERS, (string)($b['m'] ?? ''));
        $m = get_json($dir . '/meta.json');
        if (!$m) fail(404, 'This album no longer exists.');
        $at = (int)($b['at'] ?? 0); $i = (int)($b['i'] ?? -1); $found = false;
        foreach (($m['feedback'] ?? []) as $k => $f) {
            if ((int)$f['at'] !== $at || !isset($f['notes'][$i])) continue;
            $m['feedback'][$k]['notes'][$i]['done'] = !empty($b['done']) ? time() : 0;
            $found = true; break;
        }
        if (!$found) fail(404, 'This comment no longer exists.');
        put_json($dir . '/meta.json', $m);
        ok();

    case 'info': // public: reached through the share link
    case 'file':
        $dir = master_dir($MASTERS, (string)($_GET['m'] ?? ''));
        $m = get_json($dir . '/meta.json');
        if (!$m || empty($m['complete'])) fail(404, 'This link is no longer available.');
        if ($a === 'info') {
            $all = versions($MASTERS, $m['group'] ?? $m['id']);
            // Comments left on the timeline, for every version: the people holding the link see what was asked and what the studio has dealt with.
            $history = [];
            foreach ($all as $v) foreach (($v['feedback'] ?? []) as $f) {
                if (empty($f['notes'])) continue;
                $history[] = ['id' => $v['id'], 'version' => (int)($v['version'] ?? 1), 'name' => $f['name'], 'at' => $f['at'], 'status' => $f['status'],
                              'notes' => array_map(fn($n) => ['t' => $n['t'], 'text' => $n['text'], 'done' => (int)($n['done'] ?? 0)], $f['notes'])];
            }
            ok(['master' => public_meta($m), 'history' => $history,
                'versions' => array_map(fn($v) => ['id' => $v['id'], 'version' => (int)($v['version'] ?? 1), 'created' => $v['created']], $all)]);
        }
        $part = (string)($_GET['part'] ?? '');
        $path = $dir . '/' . ($part === 'manifest' ? 'manifest' : ($part === 'cover' ? 'cover' : 'blob'));
        if (!is_file($path)) fail(404, 'Not available.');
        if ($part === 'cover') {
            header('Content-Type: ' . (image_type((string)file_get_contents($path, false, null, 0, 16)) ?? 'application/octet-stream'));
            header('Cache-Control: public, max-age=31536000, immutable'); // the address changes with the picture
            header('Content-Length: ' . filesize($path));
            readfile($path); exit;
        }
        @set_time_limit(0);
        @ini_set('zlib.output_compression', '0');
        if (function_exists('apache_setenv')) @apache_setenv('no-gzip', '1');
        while (ob_get_level() > 0) ob_end_clean();
        $size = filesize($path);
        $start = 0; $end = $size - 1;
        header('Content-Type: application/octet-stream');
        header('Accept-Ranges: bytes');
        // Byte ranges let the player stream the audio instead of downloading the whole master.
        if (preg_match('/^bytes=(\d+)-(\d*)$/', (string)($_SERVER['HTTP_RANGE'] ?? ''), $r)) {
            $start = (int)$r[1];
            if ($r[2] !== '') $end = min($end, (int)$r[2]);
            if ($start > $end || $start >= $size) { http_response_code(416); header("Content-Range: bytes */$size"); exit; }
            http_response_code(206);
            header("Content-Range: bytes $start-$end/$size");
        }
        $length = $end - $start + 1;
        header('Content-Length: ' . $length);
        $f = fopen($path, 'rb');
        fseek($f, $start);
        while ($length > 0 && !feof($f) && !connection_aborted()) {
            $chunk = fread($f, (int)min(1 << 20, $length));
            if ($chunk === false || $chunk === '') break;
            echo $chunk; flush();
            $length -= strlen($chunk);
        }
        fclose($f);
        exit;

    default:
        fail(404, 'Unknown request.');
}
