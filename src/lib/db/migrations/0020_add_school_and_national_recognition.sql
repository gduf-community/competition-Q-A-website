-- Add "school_and_national" value to competition_recognition enum
ALTER TYPE "competition_recognition" ADD VALUE IF NOT EXISTS 'school_and_national';
