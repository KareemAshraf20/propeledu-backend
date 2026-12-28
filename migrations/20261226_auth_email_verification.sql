-- Existing UID-bound accounts retain temporary compatibility.
-- New and newly linked accounts require a verified Firebase email.
ALTER TABLE public.users
ADD COLUMN IF NOT EXISTS email_verification_required boolean NOT NULL DEFAULT false;
