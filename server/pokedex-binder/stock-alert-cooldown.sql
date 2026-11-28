ALTER TABLE accounts_binder_stock_alerts
 ADD COLUMN cooldown_hours SMALLINT UNSIGNED NOT NULL DEFAULT 24;
