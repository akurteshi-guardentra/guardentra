/**
 * "Why we ask" lines shown to the vendor under selected questions.
 *
 * Each line explains, in plain words, what the reviewer wants to understand.
 * Rules for this text (the test enforces them): no figures or statistics, no
 * statement about what the law requires, no statement about how Guardentra or
 * the requesting organization will score the answer, and nothing about the
 * vendor's outcome. A question without a line simply shows none.
 */
const WHY_WE_ASK: Record<string, string> = {
  do_you_maintain_current_soc_2_iso_27001_or_equivalent_third_:
    'An independent audit lets the reviewer rely on checks that someone else has already done.',
  does_a_formal_onboarding_offboarding_process_revoke_system_a:
    'An account that stays active after someone leaves is a way in that nobody is watching.',
  are_subprocessors_and_vendors_risk_assessed_before_being_onb:
    'Data shared with you may reach your own suppliers, so the reviewer wants to know how you choose them.',
  does_your_organization_enforce_multi_factor_authentication_f:
    'With a second sign-in step, a stolen password alone is not enough to reach an administrator account.',
  are_user_access_reviews_performed_at_least_quarterly_for_pro:
    'Access can pile up as people change roles. A regular review is how unneeded access gets removed.',
  is_least_privilege_access_enforced_for_customer_data_environ:
    'The fewer people who can reach customer data, the less a single compromised account can expose.',
  is_a_unique_user_id_assigned_to_every_individual_with_system:
    'With shared logins, nobody can tell afterwards who did what.',
  is_customer_data_encrypted_at_rest_using_industry_standard_a:
    'Encryption at rest keeps stored data unreadable if a disk, backup or storage account falls into the wrong hands.',
  is_data_encrypted_in_transit_tls_1_2_for_all_customer_facing:
    'Encryption in transit keeps data from being read or changed on its way between systems.',
  do_you_maintain_documented_data_retention_and_secure_deletio:
    'The reviewer wants to know what happens to their data when it is no longer needed or the contract ends.',
  are_backups_tested_for_restore_capability_at_least_annually:
    'A backup only helps if it can be restored, and a test is the way to find out before it matters.',
  do_you_maintain_a_documented_incident_response_plan_that_is_:
    'A plan that has been practised shows how you would act, and who would act, if something goes wrong.',
  can_you_notify_customers_of_a_security_incident_within_contr:
    'If their data is affected, the requesting organization needs to hear from you in time to act on its own side.',
  do_you_retain_security_logs_for_at_least_90_days_or_longer_i:
    'An incident can come to light long after it began. Older logs are what an investigation works from.',
  is_there_24_7_monitoring_or_an_on_call_rotation_for_critical:
    'The reviewer wants to know who would notice and respond to an alert outside office hours.',
  do_you_maintain_a_business_continuity_disaster_recovery_plan:
    'The requesting organization depends on your service, so it needs to know how long an outage could last and how much data could be lost.',
  have_you_tested_failover_or_recovery_procedures_in_the_last_:
    'A recovery plan that has been tested recently is one the reviewer can rely on.',
  how_frequently_does_your_organization_perform_third_party_pe:
    'An outside test looks for weaknesses the way an attacker would, so the reviewer wants to know how recent the last one is.',
};

/** The line for a question, or null when there is none for it. */
export function whyWeAsk(controlKey: string | undefined): string | null {
  if (!controlKey) return null;
  return Object.prototype.hasOwnProperty.call(WHY_WE_ASK, controlKey) ? WHY_WE_ASK[controlKey] : null;
}

export function listWhyWeAsk(): Array<{ controlKey: string; text: string }> {
  return Object.entries(WHY_WE_ASK).map(([controlKey, text]) => ({ controlKey, text }));
}
