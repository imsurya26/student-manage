-- Repeatable synthetic demonstration seed for Student Management System (SIS)
-- Preserves the 10 legacy JSONPlaceholder student rows (id 1..10) untouched.
-- Inserts clearly synthetic demo academic records, faculty, students, attendance,
-- assessments/marks, assignments, timetable, events, announcements, and fee records.

insert into public.departments (code, name, head_name, description)
values
  ('CSE-AI', 'Computer Science & AI', 'Dr. Kavitha Raman', 'Artificial Intelligence, Machine Learning, and Full-Stack Systems'),
  ('DS', 'Data Science', 'Dr. Arvind Menon', 'Statistical Modeling, Analytics, and Big Data Engineering'),
  ('ECE', 'Electronics & Communication', 'Dr. Meera Iyer', 'Embedded Systems, Signal Processing, and IoT')
on conflict (code) do nothing;

insert into public.academic_years (label, start_date, end_date, is_current)
values ('2026-2027', '2026-07-01', '2027-06-30', true)
on conflict (label) do nothing;

insert into public.semesters (academic_year_id, number, label, start_date, end_date, is_current)
select ay.id, s.num, s.label, s.sd::date, s.ed::date, s.curr
from public.academic_years ay
cross join (values
  (1, 'Semester 1 (Odd 2026)', '2026-07-01', '2026-12-15', false),
  (2, 'Semester 2 (Even 2027)', '2027-01-02', '2027-06-15', true)
) as s(num, label, sd, ed, curr)
where ay.label = '2026-2027'
on conflict (academic_year_id, number) do nothing;

insert into public.courses (code, name, department_id, duration_years, total_semesters, description)
select c.code, c.name, d.id, 4, 8, c.descr
from (values
  ('BTECH-AI', 'B.Tech AI & Full Stack', 'CSE-AI', 'Four-year undergraduate program in AI engineering'),
  ('BSC-DS', 'B.Sc Data Science', 'DS', 'Undergraduate program in statistical computing'),
  ('BTECH-ECE', 'B.Tech Embedded Systems', 'ECE', 'Undergraduate program in electronics and IoT')
) as c(code, name, dcode, descr)
join public.departments d on d.code = c.dcode
on conflict (code) do nothing;

insert into public.class_sections (course_id, semester_id, name, room, capacity)
select co.id, sem.id, sec.name, sec.room, 60
from (values
  ('BTECH-AI', 'A', 'B-204'),
  ('BSC-DS', 'A', 'C-310'),
  ('BTECH-ECE', 'A', 'A-108')
) as sec(ccode, name, room)
join public.courses co on co.code = sec.ccode
left join public.semesters sem on sem.number = 2 and sem.is_current = true
on conflict (course_id, name) do nothing;

insert into public.subjects (code, name, department_id, course_id, semester_number, credits, description)
select s.code, s.name, d.id, co.id, 2, s.credits, s.descr
from (values
  ('AI201', 'Machine Learning Foundations', 'CSE-AI', 'BTECH-AI', 4.0, 'Supervised, unsupervised learning and evaluation'),
  ('CS202', 'Database Management Systems', 'CSE-AI', 'BTECH-AI', 4.0, 'SQL, normalization, indexing, and transactions'),
  ('CS203', 'Full-Stack Web Engineering', 'CSE-AI', 'BTECH-AI', 3.0, 'React, REST APIs, Node.js, and security'),
  ('DS201', 'Applied Statistics', 'DS', 'BSC-DS', 4.0, 'Probability, inference, and regression'),
  ('EC201', 'Microcontrollers & IoT', 'ECE', 'BTECH-ECE', 3.0, 'ARM Cortex fundamentals and sensor networks')
) as s(code, name, dcode, ccode, credits, descr)
join public.departments d on d.code = s.dcode
left join public.courses co on co.code = s.ccode
on conflict (code) do nothing;

insert into public.faculty (employee_code, name, email, department_id, designation, phone)
select f.code, f.name, f.email, d.id, f.desig, f.phone
from (values
  ('FAC-101', 'Dr. Kavitha Raman', 'kavitha.raman@sis.example.edu', 'CSE-AI', 'Professor & HOD', '98400-10101'),
  ('FAC-102', 'Prof. Suresh Babu', 'suresh.babu@sis.example.edu', 'CSE-AI', 'Associate Professor', '98400-10102'),
  ('FAC-103', 'Dr. Arvind Menon', 'arvind.menon@sis.example.edu', 'DS', 'Professor & HOD', '98400-10103'),
  ('FAC-104', 'Dr. Meera Iyer', 'meera.iyer@sis.example.edu', 'ECE', 'Associate Professor', '98400-10104')
) as f(code, name, email, dcode, desig, phone)
join public.departments d on d.code = f.dcode
on conflict (employee_code) do nothing;

insert into public.faculty_assignments (faculty_id, subject_id, section_id, academic_year_id)
select f.id, s.id, sec.id, ay.id
from (values
  ('FAC-101', 'AI201', 'BTECH-AI', 'A'),
  ('FAC-102', 'CS202', 'BTECH-AI', 'A'),
  ('FAC-102', 'CS203', 'BTECH-AI', 'A'),
  ('FAC-103', 'DS201', 'BSC-DS', 'A'),
  ('FAC-104', 'EC201', 'BTECH-ECE', 'A')
) as m(fcode, scode, ccode, secname)
join public.faculty f on f.employee_code = m.fcode
join public.subjects s on s.code = m.scode
left join public.courses co on co.code = m.ccode
left join public.class_sections sec on sec.course_id = co.id and sec.name = m.secname
left join public.academic_years ay on ay.label = '2026-2027'
on conflict do nothing;

-- 6 synthetic demo students (preserves legacy IDs 1..10 untouched)
insert into public.students (
  name, email, department, phone, username, city,
  register_number, department_id, course_id, section_id, academic_year_id,
  semester_number, enrollment_date, status
)
select
  st.name, st.email, d.name, st.phone, st.uname, st.city,
  st.reg, d.id, co.id, sec.id, ay.id, 2, st.edate::date, 'active'
from (values
  ('Aarav Nair', 'aarav.nair@sis.example.edu', 'CSE-AI', 'BTECH-AI', 'A', '90001-10001', 'aarav.n', 'Chennai', 'REG2026-001', '2026-07-05'),
  ('Diya Krishnan', 'diya.krishnan@sis.example.edu', 'CSE-AI', 'BTECH-AI', 'A', '90001-10002', 'diya.k', 'Bengaluru', 'REG2026-002', '2026-07-05'),
  ('Rohan Kulkarni', 'rohan.kulkarni@sis.example.edu', 'CSE-AI', 'BTECH-AI', 'A', '90001-10003', 'rohan.k', 'Pune', 'REG2026-003', '2026-07-06'),
  ('Ananya Subramanian', 'ananya.s@sis.example.edu', 'DS', 'BSC-DS', 'A', '90001-10004', 'ananya.s', 'Coimbatore', 'REG2026-004', '2026-07-07'),
  ('Vikram Joshi', 'vikram.joshi@sis.example.edu', 'DS', 'BSC-DS', 'A', '90001-10005', 'vikram.j', 'Hyderabad', 'REG2026-005', '2026-07-08'),
  ('Sneha Reddy', 'sneha.reddy@sis.example.edu', 'ECE', 'BTECH-ECE', 'A', '90001-10006', 'sneha.r', 'Kochi', 'REG2026-006', '2026-07-09')
) as st(name, email, dcode, ccode, secname, phone, uname, city, reg, edate)
join public.departments d on d.code = st.dcode
join public.courses co on co.code = st.ccode
left join public.class_sections sec on sec.course_id = co.id and sec.name = st.secname
left join public.academic_years ay on ay.label = '2026-2027'
where not exists (select 1 from public.students ex where upper(ex.register_number) = upper(st.reg));

-- Attendance sessions + records (6 realistic sessions across 3 subjects)
insert into public.attendance_sessions (subject_id, section_id, faculty_id, session_date, start_time, end_time, topic)
select s.id, sec.id, f.id, x.sdate::date, x.st::time, x.et::time, x.topic
from (values
  ('AI201', 'BTECH-AI', 'FAC-101', '2026-12-16', '09:00', '10:00', 'Linear Regression & Gradient Descent'),
  ('AI201', 'BTECH-AI', 'FAC-101', '2026-12-19', '09:00', '10:00', 'Logistic Regression & Metrics'),
  ('AI201', 'BTECH-AI', 'FAC-101', '2026-12-23', '09:00', '10:00', 'Decision Trees & Overfitting'),
  ('CS202', 'BTECH-AI', 'FAC-102', '2026-12-17', '10:15', '11:15', '1NF, 2NF, and 3NF Normalization'),
  ('CS202', 'BTECH-AI', 'FAC-102', '2026-12-21', '10:15', '11:15', 'B-Tree Indexing & Query Plans'),
  ('CS203', 'BTECH-AI', 'FAC-102', '2026-12-22', '11:30', '12:30', 'Express Middleware & JWT Auth')
) as x(scode, ccode, fcode, sdate, st, et, topic)
join public.subjects s on s.code = x.scode
join public.courses co on co.code = x.ccode
left join public.class_sections sec on sec.course_id = co.id and sec.name = 'A'
left join public.faculty f on f.employee_code = x.fcode
on conflict do nothing;

insert into public.attendance_records (session_id, student_id, status, remarks)
select sess.id, stu.id, r.st, r.rem
from (values
  ('AI201', '2026-12-16', 'REG2026-001', 'present', ''),
  ('AI201', '2026-12-19', 'REG2026-001', 'present', ''),
  ('AI201', '2026-12-23', 'REG2026-001', 'late', 'Traffic delay'),
  ('CS202', '2026-12-17', 'REG2026-001', 'present', ''),
  ('CS202', '2026-12-21', 'REG2026-001', 'present', ''),
  ('CS203', '2026-12-22', 'REG2026-001', 'present', ''),
  ('AI201', '2026-12-16', 'REG2026-002', 'present', ''),
  ('AI201', '2026-12-19', 'REG2026-002', 'present', ''),
  ('AI201', '2026-12-23', 'REG2026-002', 'present', ''),
  ('CS202', '2026-12-17', 'REG2026-002', 'excused', 'Medical leave'),
  ('CS202', '2026-12-21', 'REG2026-002', 'present', ''),
  ('CS203', '2026-12-22', 'REG2026-002', 'present', ''),
  ('AI201', '2026-12-16', 'REG2026-003', 'absent', ''),
  ('AI201', '2026-12-19', 'REG2026-003', 'absent', ''),
  ('AI201', '2026-12-23', 'REG2026-003', 'present', ''),
  ('CS202', '2026-12-17', 'REG2026-003', 'absent', ''),
  ('CS202', '2026-12-21', 'REG2026-003', 'late', ''),
  ('CS203', '2026-12-22', 'REG2026-003', 'absent', '')
) as r(scode, sdate, reg, st, rem)
join public.subjects s on s.code = r.scode
join public.attendance_sessions sess on sess.subject_id = s.id and sess.session_date = r.sdate::date
join public.students stu on stu.register_number = r.reg
on conflict (session_id, student_id) do nothing;

-- Assessments & Marks
insert into public.assessments (subject_id, title, exam_type, max_marks, weightage, assessment_date, semester_number)
select s.id, a.title, a.etype, a.maxm, a.wt, a.adate::date, 2
from (values
  ('AI201', 'Internal Assessment 1', 'internal', 50, 25, '2026-12-10'),
  ('CS202', 'Normalization Midterm', 'midterm', 100, 40, '2026-12-14'),
  ('CS203', 'Full-Stack Practical Lab', 'practical', 50, 30, '2026-12-20')
) as a(scode, title, etype, maxm, wt, adate)
join public.subjects s on s.code = a.scode
where not exists (select 1 from public.assessments ex where ex.subject_id = s.id and ex.title = a.title);

insert into public.marks (assessment_id, student_id, obtained_marks, remarks)
select a.id, stu.id, m.score, m.rem
from (values
  ('AI201', 'Internal Assessment 1', 'REG2026-001', 44, 'Strong feature engineering'),
  ('AI201', 'Internal Assessment 1', 'REG2026-002', 47, 'Excellent analysis'),
  ('AI201', 'Internal Assessment 1', 'REG2026-003', 28, 'Needs revision on bias-variance'),
  ('CS202', 'Normalization Midterm', 'REG2026-001', 86, ''),
  ('CS202', 'Normalization Midterm', 'REG2026-002', 92, 'Top score'),
  ('CS202', 'Normalization Midterm', 'REG2026-003', 54, 'Review 3NF examples'),
  ('CS203', 'Full-Stack Practical Lab', 'REG2026-001', 45, ''),
  ('CS203', 'Full-Stack Practical Lab', 'REG2026-002', 48, ''),
  ('CS203', 'Full-Stack Practical Lab', 'REG2026-003', 31, '')
) as m(scode, title, reg, score, rem)
join public.subjects s on s.code = m.scode
join public.assessments a on a.subject_id = s.id and a.title = m.title
join public.students stu on stu.register_number = m.reg
on conflict (assessment_id, student_id) do nothing;

-- Assignments & Submissions
insert into public.assignments (subject_id, section_id, faculty_id, title, description, due_date, max_marks)
select s.id, sec.id, f.id, a.title, a.descr, a.due::timestamptz, a.maxm
from (values
  ('AI201', 'BTECH-AI', 'FAC-101', 'Build a Linear Regression Notebook', 'Implement gradient descent from scratch on synthetic housing data.', '2027-01-08T17:00:00Z', 25),
  ('CS202', 'BTECH-AI', 'FAC-102', 'Schema Normalization Case Study', 'Convert an unnormalized retail table to 3NF with ER diagram.', '2027-01-04T17:00:00Z', 30),
  ('CS203', 'BTECH-AI', 'FAC-102', 'REST API Auth Middleware', 'Implement JWT verification and RBAC guards in Express 5.', '2026-12-27T17:00:00Z', 20)
) as a(scode, ccode, fcode, title, descr, due, maxm)
join public.subjects s on s.code = a.scode
join public.courses co on co.code = a.ccode
left join public.class_sections sec on sec.course_id = co.id and sec.name = 'A'
left join public.faculty f on f.employee_code = a.fcode
where not exists (select 1 from public.assignments ex where ex.subject_id = s.id and ex.title = a.title);

insert into public.assignment_submissions (assignment_id, student_id, status, submission_note, submitted_at, marks_obtained, feedback)
select a.id, stu.id, sub.st, sub.note, sub.sat::timestamptz, sub.marks, sub.fb
from (values
  ('CS203', 'REST API Auth Middleware', 'REG2026-001', 'graded', 'Submitted GitHub branch.', '2026-12-26T15:00:00Z', 19, 'Clean middleware separation.'),
  ('CS203', 'REST API Auth Middleware', 'REG2026-002', 'graded', 'All tests passing.', '2026-12-25T11:30:00Z', 20, 'Excellent security checks.'),
  ('CS203', 'REST API Auth Middleware', 'REG2026-003', 'pending', '', null, null, ''),
  ('CS202', 'Schema Normalization Case Study', 'REG2026-001', 'submitted', 'Uploaded ER PDF summary.', '2026-12-29T10:00:00Z', null, ''),
  ('CS202', 'Schema Normalization Case Study', 'REG2026-002', 'pending', '', null, null, ''),
  ('AI201', 'Build a Linear Regression Notebook', 'REG2026-003', 'pending', '', null, null, '')
) as sub(scode, title, reg, st, note, sat, marks, fb)
join public.subjects s on s.code = sub.scode
join public.assignments a on a.subject_id = s.id and a.title = sub.title
join public.students stu on stu.register_number = sub.reg
on conflict (assignment_id, student_id) do nothing;

-- Timetable entries (Mon=1..Fri=5)
insert into public.timetable_entries (section_id, subject_id, faculty_id, day_of_week, start_time, end_time, room)
select sec.id, s.id, f.id, t.dow, t.st::time, t.et::time, t.room
from (values
  ('BTECH-AI', 'AI201', 'FAC-101', 1, '09:00', '10:00', 'B-204'),
  ('BTECH-AI', 'CS202', 'FAC-102', 1, '10:15', '11:15', 'B-204'),
  ('BTECH-AI', 'CS203', 'FAC-102', 2, '11:30', '12:30', 'Lab-2'),
  ('BTECH-AI', 'AI201', 'FAC-101', 3, '09:00', '10:00', 'B-204'),
  ('BTECH-AI', 'CS202', 'FAC-102', 4, '10:15', '11:15', 'B-204'),
  ('BTECH-AI', 'CS203', 'FAC-102', 5, '14:00', '15:30', 'Lab-2'),
  ('BSC-DS', 'DS201', 'FAC-103', 2, '09:00', '10:30', 'C-310'),
  ('BTECH-ECE', 'EC201', 'FAC-104', 4, '09:00', '10:30', 'A-108')
) as t(ccode, scode, fcode, dow, st, et, room)
join public.courses co on co.code = t.ccode
left join public.class_sections sec on sec.course_id = co.id and sec.name = 'A'
join public.subjects s on s.code = t.scode
left join public.faculty f on f.employee_code = t.fcode
where not exists (
  select 1 from public.timetable_entries ex
  where ex.section_id = sec.id and ex.day_of_week = t.dow and ex.start_time = t.st::time
);

-- Academic events
insert into public.academic_events (title, event_type, start_date, end_date, department_id, description)
select e.title, e.etype, e.sd::timestamptz, e.ed::timestamptz, d.id, e.descr
from (values
  ('AI201 Project Review Seminar', 'seminar', '2027-01-06T09:30:00Z', '2027-01-06T12:00:00Z', 'CSE-AI', 'Short presentations of regression models.'),
  ('Semester 2 Midterm Examination', 'exam', '2027-01-18T09:00:00Z', '2027-01-22T13:00:00Z', null, 'Institution-wide midterm examinations.'),
  ('Pongal Institutional Holiday', 'holiday', '2027-01-14T00:00:00Z', '2027-01-15T23:59:59Z', null, 'Campus closed for festival holiday.'),
  ('Full-Stack Deployment Workshop', 'workshop', '2027-01-11T14:00:00Z', '2027-01-11T17:00:00Z', 'CSE-AI', 'Hands-on CI/CD and security checklist.')
) as e(title, etype, sd, ed, dcode, descr)
left join public.departments d on d.code = e.dcode
where not exists (select 1 from public.academic_events ex where ex.title = e.title);

-- Announcements
insert into public.announcements (title, body, scope, department_id, is_important)
select a.title, a.body, a.scope, d.id, a.imp
from (values
  ('Even Semester 2027 Schedule Published', 'Weekly timetables and midterm exam dates are now live in the Timetable and Calendar sections.', 'global', null, true),
  ('CS202 Normalization Case Study Reminder', 'Submit your ER diagram and 3NF breakdown before 4 January 2027 at 5:00 PM UTC.', 'department', 'CSE-AI', false),
  ('Demo Fee Records Disclaimer', 'Fee balances shown in this system are synthetic demonstration records only. No real payments are processed.', 'global', null, false)
) as a(title, body, scope, dcode, imp)
left join public.departments d on d.code = a.dcode
where not exists (select 1 from public.announcements ex where ex.title = a.title);

-- Fee records & demonstration payments (NO real bank/card data)
insert into public.fee_records (student_id, category, description, amount_due, due_date, academic_year_id)
select stu.id, f.cat, f.descr, f.amt, f.due::date, ay.id
from (values
  ('REG2026-001', 'Tuition Fee', 'Semester 2 Tuition (Demo Record)', 45000.00, '2027-01-20'),
  ('REG2026-002', 'Tuition Fee', 'Semester 2 Tuition (Demo Record)', 45000.00, '2027-01-20'),
  ('REG2026-003', 'Tuition Fee', 'Semester 2 Tuition (Demo Record)', 45000.00, '2027-01-20'),
  ('REG2026-001', 'Lab Fee', 'AI & Cloud Lab Fee (Demo Record)', 5000.00, '2027-01-25'),
  ('REG2026-004', 'Tuition Fee', 'Semester 2 Tuition (Demo Record)', 40000.00, '2027-01-20')
) as f(reg, cat, descr, amt, due)
join public.students stu on stu.register_number = f.reg
left join public.academic_years ay on ay.label = '2026-2027'
where not exists (
  select 1 from public.fee_records ex
  where ex.student_id = stu.id and ex.category = f.cat and ex.description = f.descr
);

insert into public.payment_records (fee_record_id, amount_paid, payment_date, payment_mode, reference_code, notes)
select fr.id, p.amt, p.pdate::date, p.mode, p.ref, p.notes
from (values
  ('REG2026-001', 'Tuition Fee', 25000.00, '2026-12-18', 'bank_transfer', 'DEMO-RCPT-1001', 'Partial installment (demo)'),
  ('REG2026-002', 'Tuition Fee', 45000.00, '2026-12-15', 'scholarship', 'DEMO-SCH-2001', 'Full merit waiver (demo)'),
  ('REG2026-001', 'Lab Fee', 5000.00, '2026-12-20', 'upi_demo', 'DEMO-UPI-3001', 'Demo acknowledgment only')
) as p(reg, cat, amt, pdate, mode, ref, notes)
join public.students stu on stu.register_number = p.reg
join public.fee_records fr on fr.student_id = stu.id and fr.category = p.cat
where not exists (select 1 from public.payment_records ex where ex.reference_code = p.ref);
