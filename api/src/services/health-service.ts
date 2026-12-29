import { HealthRepository, healthRepository } from '../repositories/health-repository'

class HealthService {
  constructor(private readonly health: HealthRepository) {}

  async checkDatabase(): Promise<void> {
    await this.health.ping()
  }
}

export const healthService = new HealthService(healthRepository)
