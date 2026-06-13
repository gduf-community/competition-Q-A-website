drop index if exists registration_competition_applicant_active_unique;

create unique index if not exists registration_competition_applicant_sub_track_active_unique
  on registration (
    competition_id,
    applicant_user_id,
    coalesce(payload_json ->> 'selectedSubTrack', '')
  )
  where status in ('draft', 'submitted', 'approved', 'rejected');
