import { Module } from '@nestjs/common';
import { ExportController } from './export.controller';
import { ReportsController } from '../reports/reports.controller';
import { SupabaseService } from '../common/supabase.client';

@Module({
  controllers: [ExportController, ReportsController],
  providers: [SupabaseService],
})
export class ExportModule {}
