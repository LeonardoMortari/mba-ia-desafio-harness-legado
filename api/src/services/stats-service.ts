import { StatsSummary } from '../domain/ticket'
import { StatsRepository, statsRepository } from '../repositories/stats-repository'

class StatsService {
  constructor(private readonly stats: StatsRepository) {}

  async getSummary(): Promise<StatsSummary> {
    const { statusRows, categoryRows, priorityRows } = await this.stats.getTicketCounts()

    const byStatus: StatsSummary['byStatus'] = { open: 0, in_progress: 0, resolved: 0 }
    for (const row of statusRows) {
      byStatus[row.status] = row.count
    }

    const byCategory: StatsSummary['byCategory'] = {
      billing: 0,
      technical: 0,
      account: 0,
      other: 0,
      untriaged: 0,
    }
    for (const row of categoryRows) {
      byCategory[row.category ?? 'untriaged'] = row.count
    }

    const byPriority: StatsSummary['byPriority'] = {
      low: 0,
      medium: 0,
      high: 0,
      urgent: 0,
      untriaged: 0,
    }
    for (const row of priorityRows) {
      byPriority[row.priority ?? 'untriaged'] = row.count
    }

    return { byStatus, byCategory, byPriority }
  }
}

export const statsService = new StatsService(statsRepository)
