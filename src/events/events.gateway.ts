import { isAllowedOrigin } from '../common/cors';
import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayInit,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { invalidateLedgerCache } from '../stock/allocation-algorithm';

@WebSocketGateway({
  cors: {
    // Same allow-list as the HTTP API (src/common/cors.ts).
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) =>
      callback(null, isAllowedOrigin(origin)),
    credentials: true,
  },
})
export class EventsGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer() server: Server;
  private logger: Logger = new Logger('EventsGateway');

  constructor(private readonly jwtService: JwtService) {}

  afterInit(server: Server) {
    this.logger.log('WebSocket Gateway initialized');
  }

  async handleConnection(client: Socket, ...args: any[]) {
    try {
      const token = client.handshake.auth?.token;
      if (!token) {
        throw new Error('No token provided');
      }
      const payload = await this.jwtService.verifyAsync(token);
      this.logger.log(`Client connected: ${client.id} (User: ${payload.sub || payload.id})`);
    } catch (error) {
      this.logger.warn(`Unauthorized connection attempt rejected: ${client.id} - ${error.message}`);
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  /**
   * Broadcasts an entity update to all connected clients
   * @param type - The entity type (e.g., 'STOCK', 'QUOTATION', 'SALES_ORDER')
   * @param id - The UUID of the updated entity
   */
  broadcastEntityUpdate(type: string, id: string) {
    this.logger.log(`Broadcasting entity update: ${type} - ${id}`);
    if (type === 'STOCK') {
      invalidateLedgerCache(id);
    }
    this.server.emit('entityUpdated', { type, id });
  }
}
