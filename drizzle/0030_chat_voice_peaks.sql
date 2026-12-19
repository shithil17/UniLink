-- A voice note's waveform, drawn before the sound is played: one character per bar, set when the
-- upload is set up. Nullable: older rows and notes sent without one show an even row of bars.
-- Hand-written: the drizzle snapshots are stale.
ALTER TABLE `chat_files` ADD `peaks` text;
