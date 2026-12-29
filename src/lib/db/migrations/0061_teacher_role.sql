-- PostgreSQL requires a commit before the new label can be used.
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'teacher_user';
