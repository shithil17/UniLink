-- SEED DATA: pre-registered NSU students for the Rides & Bus module.
-- Edit this file (or add a new migration) to change the demo users.
-- NOTE: the phone numbers are placeholders (017000000xx). Put real numbers here if you want the
-- one-tap Call button to ring an actual phone while testing.
-- vehicle_type NULL = passenger-only student. bike serves bike rides; car serves car + shared.
INSERT OR IGNORE INTO `ride_users`
  (`id`, `name`, `student_id`, `email`, `phone`, `vehicle_type`, `vehicle_model`, `plate_number`, `rating`, `created_at`)
VALUES
  (1, 'Tanvir Ahmed',    '2211451042', 'tanvir.ahmed@northsouth.edu',    '01700000001', NULL,   NULL,                  NULL,                   4.9, strftime('%s','now') * 1000),
  (2, 'Sadia Rahman',    '2221763642', 'sadia.rahman@northsouth.edu',    '01700000002', NULL,   NULL,                  NULL,                   4.8, strftime('%s','now') * 1000),
  (3, 'Abrar Hasan',     '2112308042', 'abrar.hasan@northsouth.edu',     '01700000003', 'bike', 'Yamaha FZS V3',       'Dhaka Metro-LA 45-2193', 5.0, strftime('%s','now') * 1000),
  (4, 'Nusrat Jahan',    '2231094642', 'nusrat.jahan@northsouth.edu',    '01700000004', NULL,   NULL,                  NULL,                   4.7, strftime('%s','now') * 1000),
  (5, 'Rafiul Karim',    '2013582042', 'rafiul.karim@northsouth.edu',    '01700000005', 'car',  'Toyota Axio',         'Dhaka Metro-GA 21-4087', 4.8, strftime('%s','now') * 1000),
  (6, 'Mahin Chowdhury', '2122745642', 'mahin.chowdhury@northsouth.edu', '01700000006', 'bike', 'Honda CB Hornet 160R', 'Dhaka Metro-LA 31-7742', 4.6, strftime('%s','now') * 1000),
  (7, 'Farhana Islam',   '2021196042', 'farhana.islam@northsouth.edu',   '01700000007', 'car',  'Toyota Noah',         'Dhaka Metro-CHA 11-5530', 4.9, strftime('%s','now') * 1000),
  (8, 'Imran Hossain',   '2211873642', 'imran.hossain@northsouth.edu',   '01700000008', 'bike', 'Suzuki Gixxer SF',    'Dhaka Metro-LA 52-0816', 4.5, strftime('%s','now') * 1000);
