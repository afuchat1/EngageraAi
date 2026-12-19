-- Engagera credits, backed by AfuChat's Acoin balance.
--
-- A user's credits are their AfuChat Acoin balance (public.profiles.acoin).
-- This migration never writes to an AfuChat table: Engagera only reads that
-- balance and records its own spend in engagera_credit_ledger, so the credits
-- available here are always "Acoin balance − everything Engagera charged".
-- Safe to run repeatedly.

CREATE TABLE IF NOT EXISTS public.engagera_credit_ledger (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  api_key_id    bigint,
  cost          integer NOT NULL DEFAULT 0 CHECK (cost >= 0),
  charged       integer NOT NULL DEFAULT 0 CHECK (charged >= 0),
  reason        text NOT NULL DEFAULT 'chat',
  model         text,
  input_tokens  integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS engagera_credit_ledger_user_idx
  ON public.engagera_credit_ledger (user_id, created_at DESC);

ALTER TABLE public.engagera_credit_ledger ENABLE ROW LEVEL SECURITY;
-- No policies on purpose: the ledger is read and written only by the API
-- Worker through the service role, never by a browser or the anon key.

-- AfuChat balance, Engagera spend and the credits left to use, in one read.
CREATE OR REPLACE FUNCTION public.engagera_credit_summary(p_user_id uuid)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'acoin', COALESCE((SELECT acoin FROM public.profiles WHERE id = p_user_id), 0),
    'spent', COALESCE((SELECT SUM(charged) FROM public.engagera_credit_ledger WHERE user_id = p_user_id), 0),
    'available', GREATEST(
      COALESCE((SELECT acoin FROM public.profiles WHERE id = p_user_id), 0)
      - COALESCE((SELECT SUM(charged) FROM public.engagera_credit_ledger WHERE user_id = p_user_id), 0),
      0
    )
  );
$$;

-- Records one charge. The charge is clamped to the credits actually left, so a
-- request already in flight can never push the balance below zero, and a
-- per-account advisory lock stops two concurrent requests from spending the
-- same credits.
CREATE OR REPLACE FUNCTION public.engagera_charge_credits(
  p_user_id uuid,
  p_cost integer,
  p_reason text DEFAULT 'chat',
  p_model text DEFAULT NULL,
  p_input_tokens integer DEFAULT 0,
  p_output_tokens integer DEFAULT 0,
  p_api_key_id bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_available integer;
  v_charged integer;
BEGIN
  IF p_user_id IS NULL OR p_cost IS NULL OR p_cost < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_charge');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('engagera_credits:' || p_user_id::text));

  SELECT GREATEST(
    COALESCE((SELECT acoin FROM public.profiles WHERE id = p_user_id), 0)
    - COALESCE((SELECT SUM(charged) FROM public.engagera_credit_ledger WHERE user_id = p_user_id), 0),
    0
  ) INTO v_available;

  v_charged := LEAST(p_cost, v_available);

  IF v_charged > 0 THEN
    INSERT INTO public.engagera_credit_ledger
      (user_id, api_key_id, cost, charged, reason, model, input_tokens, output_tokens)
    VALUES
      (p_user_id, p_api_key_id, p_cost, v_charged, COALESCE(p_reason, 'chat'), p_model,
       COALESCE(p_input_tokens, 0), COALESCE(p_output_tokens, 0));
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'cost', p_cost,
    'charged', v_charged,
    'available_before', v_available,
    'available_after', v_available - v_charged
  );
END;
$$;

REVOKE ALL ON FUNCTION public.engagera_credit_summary(uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.engagera_charge_credits(uuid, integer, text, text, integer, integer, bigint)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.engagera_credit_summary(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.engagera_charge_credits(uuid, integer, text, text, integer, integer, bigint)
  TO service_role;
