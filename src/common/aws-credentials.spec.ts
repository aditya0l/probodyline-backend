import { awsCredentials } from './aws-credentials';

describe('awsCredentials', () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; });

  it('uses the keys when both are set', () => {
    process.env.AWS_ACCESS_KEY_ID = 'AKIAEXAMPLE';
    process.env.AWS_SECRET_ACCESS_KEY = 'secret';
    expect(awsCredentials()).toEqual({ accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret' });
  });

  it('returns undefined (SDK falls back to the IAM role) when keys are missing or blank', () => {
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
    expect(awsCredentials()).toBeUndefined();
    process.env.AWS_ACCESS_KEY_ID = '  ';
    process.env.AWS_SECRET_ACCESS_KEY = 'secret';
    expect(awsCredentials()).toBeUndefined();
  });
});
