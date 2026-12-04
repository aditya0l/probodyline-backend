/**
 * AWS credentials for the SDK clients.
 *
 * Returns the keys from the environment only when both are set. Otherwise it
 * returns undefined, so the SDK uses its default chain: on the EC2 server that
 * is the instance role (no long-lived key stored anywhere).
 */
export function awsCredentials(): { accessKeyId: string; secretAccessKey: string } | undefined {
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim();
  return accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined;
}
