CREATE TABLE IF NOT EXISTS inbox_keys (
 id VARCHAR(1024) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 pem TEXT NOT NULL, counter BIGINT UNSIGNED NOT NULL, created BIGINT NOT NULL,
 FOREIGN KEY(user_id) REFERENCES accounts_users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS inbox_pairs (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 key_id VARCHAR(1024) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 token BINARY(32) UNIQUE NOT NULL, agent VARCHAR(32) NOT NULL,
 helper TEXT NOT NULL, browser TEXT NOT NULL, created BIGINT NOT NULL,
 FOREIGN KEY(user_id) REFERENCES accounts_users(id) ON DELETE CASCADE,
 FOREIGN KEY(key_id) REFERENCES inbox_keys(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS inbox_messages (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 source_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 dedup BINARY(32) NOT NULL, agent VARCHAR(32) NOT NULL, kind VARCHAR(16) NOT NULL,
 state VARCHAR(16) NOT NULL, payload MEDIUMTEXT NOT NULL, receipt MEDIUMTEXT NULL,
 created BIGINT NOT NULL, resolved BIGINT NULL, deadline BIGINT NULL,
 UNIQUE(source_id,dedup), INDEX(user_id,state,created), INDEX(resolved), INDEX(deadline),
 FOREIGN KEY(user_id) REFERENCES accounts_users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS inbox_challenges (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 session_hash BINARY(32) NOT NULL, challenge VARCHAR(100) NOT NULL,
 intent MEDIUMTEXT NOT NULL, expires BIGINT NOT NULL, INDEX(expires),
 FOREIGN KEY(user_id) REFERENCES accounts_users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS inbox_devices (
 id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 session_hash BINARY(32) NOT NULL, endpoint BINARY(32) UNIQUE NOT NULL,
 subscription TEXT NOT NULL, prefs TEXT NOT NULL, created BIGINT NOT NULL,
 FOREIGN KEY(user_id) REFERENCES accounts_users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS inbox_delivery (
 device_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 message_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 attempts INT NOT NULL DEFAULT 0, due BIGINT NOT NULL, INDEX(due),
 PRIMARY KEY(device_id,message_id),
 FOREIGN KEY(device_id) REFERENCES inbox_devices(id) ON DELETE CASCADE,
 FOREIGN KEY(message_id) REFERENCES inbox_messages(id) ON DELETE CASCADE
) ENGINE=InnoDB;
