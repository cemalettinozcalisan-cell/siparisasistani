import { Module } from '@nestjs/common';
import { OrdersListController } from './orders-list.controller';
import { SupabaseService } from '../common/supabase.client';
import { EventBusModule } from '../event-bus/event-bus.module';
import { TimelineModule } from '../timeline/timeline.module';
import { OrderEngineModule } from '../order-engine/order-engine.module';

@Module({
  imports: [EventBusModule, TimelineModule, OrderEngineModule],
  controllers: [OrdersListController],
  providers: [SupabaseService],
})
export class OrdersListModule {}
