CREATE TABLE IF NOT EXISTS wear_reminders (
  endpoint TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  email TEXT NOT NULL,
  zone TEXT NOT NULL,
  at_time TEXT NOT NULL,
  last_day TEXT
);
