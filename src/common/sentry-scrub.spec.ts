jest.mock('@sentry/nestjs', () => ({
  captureException: jest.fn(),
  withScope: (fn: (scope: { setTag: () => void }) => void) => fn({ setTag: () => undefined }),
}));
import { scrubEvent } from './sentry-scrub';
import * as Sentry from '@sentry/nestjs';
import { HttpException, HttpStatus, ArgumentsHost } from '@nestjs/common';
import { HttpExceptionFilter } from './filters/http-exception.filter';

describe('scrubEvent', () => {
  it('drops expected dormant-product refusals', () => {
    expect(scrubEvent({ type: undefined, exception: { values: [{ value: 'PRODUCT_DORMANT: BL05_TT is dormant' }] } } as any)).toBeNull();
  });

  it('removes bodies, cookies, auth headers and query strings', () => {
    const out = scrubEvent({
      type: undefined,
      message: 'boom',
      request: {
        url: 'https://api.x/api/quotes?token=abc&phone=999',
        data: { password: 'p' },
        cookies: { s: '1' },
        query_string: 'token=abc',
        headers: { Authorization: 'Bearer t', Cookie: 'c', 'user-agent': 'ua' },
      },
      user: { id: 'u1', email: 'a@b.c', ip_address: '1.2.3.4' },
    } as any)!;
    expect(out.request).toEqual({ url: 'https://api.x/api/quotes', headers: { 'user-agent': 'ua' } });
    expect(out.user).toEqual({ id: 'u1' });
  });
});

describe('HttpExceptionFilter -> Sentry', () => {
  const host = (url = '/api/x') =>
    ({
      switchToHttp: () => ({
        getResponse: () => ({ status: () => ({ json: () => undefined }) }),
        getRequest: () => ({ url, method: 'GET', requestId: 'r1' }),
      }),
    }) as unknown as ArgumentsHost;
  const spy = Sentry.captureException as jest.Mock;
  beforeEach(() => {
    spy.mockClear();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('reports unexpected errors (500)', () => {
    new HttpExceptionFilter().catch(new Error('db exploded'), host());
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('does not report 4xx or dormant-product refusals', () => {
    const f = new HttpExceptionFilter();
    f.catch(new HttpException('nope', HttpStatus.UNAUTHORIZED), host());
    f.catch(new HttpException('missing', HttpStatus.NOT_FOUND), host());
    f.catch(new Error('PRODUCT_DORMANT: BL05_TT is dormant and cannot take stock in or out'), host());
    expect(spy).not.toHaveBeenCalled();
  });
});
