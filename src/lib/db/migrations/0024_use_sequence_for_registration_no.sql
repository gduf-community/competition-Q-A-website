create sequence if not exists application_registration_no_seq;

select setval(
  'application_registration_no_seq',
  coalesce(
    (
      select max((regexp_match(registration_no, '[0-9]+$'))[1]::int)
      from registration
      where registration_no ~ '[0-9]+$'
    ),
    0
  ) + 1,
  false
);
