-- Pay Now requests are held as pending_payment until Stripe webhook confirms.
ALTER TYPE "public"."help_request_status" ADD VALUE IF NOT EXISTS 'pending_payment';
