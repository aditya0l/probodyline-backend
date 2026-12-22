import { isAllowedOrigin, rejectDisallowedOrigin } from './cors';

describe('CORS allow-list', () => {
  const saved = process.env.FRONTEND_URL;
  afterEach(() => { process.env.FRONTEND_URL = saved; });

  it('allows the dashboard, its own previews, local dev and no-origin requests', () => {
    expect(isAllowedOrigin('https://probodyline-dashboard.vercel.app')).toBe(true);
    expect(isAllowedOrigin('https://probodyline-dashboard-cilxehjgo-aditya-jaifs-projects.vercel.app')).toBe(true);
    expect(isAllowedOrigin('https://probodyline-dashboard-git-feat-x-aditya-jaifs-projects.vercel.app')).toBe(true);
    expect(isAllowedOrigin('http://localhost:3000')).toBe(true);
    expect(isAllowedOrigin(undefined)).toBe(true);
  });

  it('refuses other sites, including other Vercel apps and look-alikes', () => {
    expect(isAllowedOrigin('https://evil.vercel.app')).toBe(false);
    expect(isAllowedOrigin('https://probodyline-dashboard.vercel.app.evil.com')).toBe(false);
    expect(isAllowedOrigin('https://probodyline-dashboard-x-other-team.vercel.app')).toBe(false);
    expect(isAllowedOrigin('http://probodyline-dashboard.vercel.app')).toBe(false);
    expect(isAllowedOrigin('https://appointment.ivacbd.com')).toBe(false);
  });

  it('honours FRONTEND_URL', () => {
    process.env.FRONTEND_URL = 'https://admin.example.com/, https://b.example.com';
    expect(isAllowedOrigin('https://admin.example.com')).toBe(true);
    expect(isAllowedOrigin('https://b.example.com')).toBe(true);
  });

  it('answers foreign origins with 403 before the app runs', () => {
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    rejectDisallowedOrigin({ headers: { origin: 'https://evil.com' } } as any, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
    rejectDisallowedOrigin({ headers: { origin: 'https://probodyline-dashboard.vercel.app' } } as any, res, next);
    rejectDisallowedOrigin({ headers: {} } as any, res, next);
    expect(next).toHaveBeenCalledTimes(2);
  });
});
