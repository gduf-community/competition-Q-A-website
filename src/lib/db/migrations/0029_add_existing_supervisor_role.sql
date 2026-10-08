-- Match the existing application role enum; this grants no permissions to any user.
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'supervisor';
