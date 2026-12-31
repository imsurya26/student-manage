-- Idempotent seed migration for the 10 existing records migrated from the prior app version.
-- Note: Those 10 JSONPlaceholder records had no department (null). "Unassigned" is used
-- explicitly so no fake academic departments are invented and the NOT NULL constraint holds.
-- Safe to re-run: skips any email that already exists (case-insensitive, trimmed).

insert into public.students (name, email, department, phone, username, city)
select v.name, v.email, v.department, v.phone, v.username, v.city
from (
  values
    ('Leanne Graham', 'Sincere@april.biz', 'Unassigned', '1-770-736-8031 x56442', 'Bret', 'Gwenborough'),
    ('Ervin Howell', 'Shanna@melissa.tv', 'Unassigned', '010-692-6593 x09125', 'Antonette', 'Wisokyburgh'),
    ('Clementine Bauch', 'Nathan@yesenia.net', 'Unassigned', '1-463-123-4447', 'Samantha', 'McKenziehaven'),
    ('Patricia Lebsack', 'Julianne.OConner@kory.org', 'Unassigned', '493-170-9623 x156', 'Karianne', 'South Elvis'),
    ('Chelsey Dietrich', 'Lucio_Hettinger@annie.ca', 'Unassigned', '(254)954-1289', 'Kamren', 'Roscoeview'),
    ('Mrs. Dennis Schulist', 'Karley_Dach@jasper.info', 'Unassigned', '1-477-935-8478 x6430', 'Leopoldo_Corkery', 'South Christy'),
    ('Kurtis Weissnat', 'Telly.Hoeger@billy.biz', 'Unassigned', '210.067.6132', 'Elwyn.Skiles', 'Howemouth'),
    ('Nicholas Runolfsdottir V', 'Sherwood@rosamond.me', 'Unassigned', '586.493.6943 x140', 'Maxime_Nienow', 'Aliyaview'),
    ('Glenna Reichert', 'Chaim_McDermott@dana.io', 'Unassigned', '(775)976-6794 x41206', 'Delphine', 'Bartholomebury'),
    ('Clementina DuBuque', 'Rey.Padberg@karina.biz', 'Unassigned', '024-648-3804', 'Moriah.Stanton', 'Lebsackbury')
) as v(name, email, department, phone, username, city)
where not exists (
  select 1
  from public.students s
  where lower(btrim(s.email)) = lower(btrim(v.email))
);
