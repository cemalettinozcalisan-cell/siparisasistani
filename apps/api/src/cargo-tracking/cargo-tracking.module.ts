import { Module } from '@nestjs/common';
import { CargoTrackingService } from './cargo-tracking.service';
import { CargoTrackingController } from './cargo-tracking.controller';
import { CargoFirmFactory } from './cargo.factory';
import { YurticiProvider } from './providers/yurtici.provider';
import { ArasProvider } from './providers/aras.provider';
import { MngProvider } from './providers/mng.provider';
import { DhlProvider } from './providers/dhl.provider';
import { SuratProvider } from './providers/surat.provider';
import { PttProvider } from './providers/ptt.provider';
import { MockCargoProvider } from './providers/mock.provider';
import { TimelineModule } from '../timeline/timeline.module';
import { EventBusModule } from '../event-bus/event-bus.module';
import { MessagesModule } from '../messages/messages.module';
import { SupabaseService } from '../common/supabase.client';
import { WhatsAppConversationsService } from '../whatsapp/conversations/conversations.service';

@Module({
  imports: [TimelineModule, EventBusModule, MessagesModule],
  controllers: [CargoTrackingController],
  providers: [
    CargoTrackingService,
    CargoFirmFactory,
    SupabaseService,
    WhatsAppConversationsService,
    YurticiProvider,
    ArasProvider,
    MngProvider,
    DhlProvider,
    SuratProvider,
    PttProvider,
    MockCargoProvider,
  ],
  exports: [CargoTrackingService],
})
export class CargoTrackingModule {}