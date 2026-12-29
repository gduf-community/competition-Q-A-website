-- Only replace the original default grant of known teacher registrations.
-- Leave manually managed accounts and ambiguous historical identities alone.
UPDATE role_assignment AS a
SET role = 'teacher_user'
FROM "user" AS u
WHERE u.id = a.user_id AND u.analytics_student_kind = 'teacher'
  AND a.role = 'student_user' AND a.scope_type = 'global'
  AND a.granted_by IS NULL AND a.revoked_at IS NULL AND a.expires_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM role_assignment AS other
    WHERE other.user_id = u.id AND other.id <> a.id
      AND other.revoked_at IS NULL AND (other.expires_at IS NULL OR other.expires_at > now())
  );
