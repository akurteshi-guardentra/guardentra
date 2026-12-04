import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(process.cwd(), 'infra/envs/eu-staging');
const example = readFileSync(resolve(root, 'terraform.tfvars.example'), 'utf8');
const main = readFileSync(resolve(root, 'main.tf'), 'utf8');

describe('#134 historical EU-staging Terraform fail-closed', () => {
  it('does not publish a legacy project or service account as a copyable default', () => {
    expect(example).not.toMatch(/project_id\s*=\s*"guardentra-7f582"/);
    expect(example).not.toMatch(/@guardentra-7f582\.iam\.gserviceaccount\.com/);
    expect(example).not.toMatch(/project_id\s*=\s*"guardentra-staging"/);
    expect(example).not.toMatch(/project_id\s*=\s*"guardentra-prod"/);
    expect(example).toMatch(/project_id\s*=\s*""/);
    expect(example).toMatch(/backend_service_account_email\s*=\s*""/);
    expect(example).toMatch(/change_packet_id\s*=\s*""/);
  });

  it('rejects the legacy project and an empty execution packet before plan/apply', () => {
    expect(main).toContain('!can(regex("guardentra-7f582", var.project_id))');
    expect(main).toContain('!can(regex("guardentra-7f582", var.backend_service_account_email))');
    expect(main).toContain('variable "change_packet_id"');
    expect(main).toContain('change_packet_id is required');
  });

  it('keeps VPC and Cloud SQL off unless a later packet turns them on', () => {
    expect(main).toMatch(/variable "enable_vpc"[\s\S]*default\s*=\s*false/);
    expect(main).toMatch(/variable "enable_cloud_sql"[\s\S]*default\s*=\s*false/);
    expect(example).toMatch(/enable_vpc\s*=\s*false/);
    expect(example).toMatch(/enable_cloud_sql\s*=\s*false/);
  });
});
