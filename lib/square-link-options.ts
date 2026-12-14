// Shared checkoutOptions for every Square payment link the app creates.
//
// 2026-12-13: links made in the Square dashboard offered Cash App Pay, but
// links made through the API did not. The Checkout API only shows Cash App Pay
// when accepted_payment_methods.cash_app_pay is set. Apple Pay and Google Pay
// are listed explicitly so turning one method on never drops the others.
// bank_account (ACH) is left out on purpose: omitted means Square's default
// for the merchant.
// Reconciliation does not change: a Cash App payment still lands on the same
// order id, so app/api/webhooks/square marks the line paid as before.
export const PAYMENT_LINK_CHECKOUT_OPTIONS = {
  acceptedPaymentMethods: { applePay: true, googlePay: true, cashAppPay: true },
}
