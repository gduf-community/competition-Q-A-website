-- Extend the revision projection after both the participant and verified roster migrations.
CREATE OR REPLACE FUNCTION analytics_participant_candidates(p_revision_id uuid)
RETURNS TABLE(registration_id uuid, revision_id uuid, revision_no integer, source_slot text,
  participant_key text, user_id uuid, member_role text, identity_trust text, identity_source text,
  academic_snapshot_json jsonb, observed_at timestamptz, submitted_at timestamptz)
LANGUAGE sql STABLE AS $$
  WITH revision AS (
    SELECT v.*, r.competition_id, r.applicant_user_id, r.apply_mode, r.team_id, r.team_version, r.membership_source,
      v.created_by = r.applicant_user_id AND v.applicant_snapshot_json->>'userId' = r.applicant_user_id::text
        AND v.applicant_snapshot_json->>'accountKind' = 'student' AS verified_applicant
    FROM registration_revision v JOIN registration r ON r.id = v.registration_id
    WHERE v.id = p_revision_id AND v.action_type IN ('submit','resubmit')
  )
  SELECT v.registration_id, v.id, v.revision_no, 'applicant'::text,
    CASE WHEN v.verified_applicant THEN 'user:' || v.applicant_user_id::text END,
    CASE WHEN v.verified_applicant THEN v.applicant_user_id END,
    CASE WHEN v.apply_mode = 'team' THEN 'leader' ELSE 'applicant' END,
    CASE WHEN v.verified_applicant THEN 'verified' ELSE 'unresolved' END,
    CASE WHEN v.verified_applicant THEN 'authenticated-student'
      WHEN v.applicant_snapshot_json->>'accountKind' IN ('teacher','test') THEN 'non-student'
      ELSE 'unknown-account-kind' END,
    jsonb_build_object('college', v.applicant_snapshot_json->>'college', 'major', v.applicant_snapshot_json->>'major',
      'grade', v.applicant_snapshot_json->>'grade'), v.created_at, v.created_at
  FROM revision v
  UNION ALL
  SELECT v.registration_id, v.id, v.revision_no, 'team:' || (m.ordinality - 1)::text,
    CASE WHEN proof.student_id IS NOT NULL THEN 'user:' || proof.student_id::text END, proof.student_id,
    CASE WHEN m.value->>'memberRole' = 'advisor' THEN 'advisor'
      WHEN m.value->>'isLeader' = 'true' THEN 'leader' ELSE 'member' END,
    CASE WHEN proof.student_id IS NOT NULL THEN 'verified' ELSE 'unresolved' END,
    CASE WHEN proof.student_id IS NOT NULL THEN 'confirmed-team-student'
      WHEN tm.id IS NOT NULL AND m.value->'memberIdentityRef'->>'accountKind' IN ('teacher','test') THEN 'non-student'
      ELSE 'unverified-submission' END,
    jsonb_build_object('college', m.value->>'college', 'major', m.value->>'major', 'grade', m.value->>'grade'),
    v.created_at, v.created_at
  FROM revision v CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(v.team_snapshot_json) = 'array' THEN v.team_snapshot_json ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS m(value, ordinality)
  -- Match the frozen reference, not a name, a student number or today's account profile.
  LEFT JOIN team_membership tm ON v.membership_source = 'verified_team' AND v.created_by = v.applicant_user_id
    AND tm.team_id = v.team_id AND tm.competition_id = v.competition_id AND tm.role = 'member'
    AND m.value->>'sourceTeamId' = v.team_id::text AND m.value->>'sourceTeamVersion' = v.team_version::text
    AND m.value->>'isLeader' = 'false' AND m.value->>'memberRole' IS DISTINCT FROM 'advisor'
    AND tm.id::text = m.value->'memberIdentityRef'->>'membershipId'
    AND tm.user_id::text = m.value->'memberIdentityRef'->>'userId'
  CROSS JOIN LATERAL (SELECT CASE WHEN m.value->'memberIdentityRef'->>'accountKind' = 'student'
    THEN tm.user_id END AS student_id) proof
  WHERE (m.ordinality = 1 AND m.value->>'isLeader' = 'true'
    AND m.value->'identity'->>'source' = 'server-applicant'
    AND m.value->'identity'->>'userId' = v.applicant_user_id::text) IS NOT TRUE;
$$;
