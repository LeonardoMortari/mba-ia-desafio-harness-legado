import { describe, expect, it } from 'vitest'
import { DomainError } from '../domain/errors'
import { CurrentUser, Ticket, TicketAttachment } from '../domain/ticket'
import { AttachmentRepository } from '../repositories/attachment-repository'
import { AttachmentService } from './attachment-service'
import { TicketService } from './ticket-service'

function fakeTicketService(ticket: Ticket) {
  return {
    getById: async (user: CurrentUser, id: string) => {
      if (id !== ticket.id || (user.role === 'customer' && user.id !== ticket.customerId)) {
        throw new DomainError(404, 'not_found', 'Chamado não encontrado')
      }
      return ticket
    },
  } as unknown as TicketService
}

const fakeAttachments: AttachmentRepository = {
  create: async (data): Promise<TicketAttachment> => ({ id: 'att1', createdAt: new Date(), ...data }),
  findById: async () => null,
}

const now = new Date()
const ticket: Ticket = {
  id: 't1',
  title: 'Chamado',
  description: 'Descrição do chamado',
  status: 'open',
  category: null,
  priority: null,
  triageStatus: 'pending',
  customerId: 'c1',
  assigneeId: null,
  createdAt: now,
  updatedAt: now,
}

describe('AttachmentService', () => {
  const service = new AttachmentService(fakeAttachments, fakeTicketService(ticket))
  const customer: CurrentUser = { id: 'c1', role: 'customer' }
  const otherCustomer: CurrentUser = { id: 'c2', role: 'customer' }

  it('exige arquivo', async () => {
    await expect(service.upload(customer, 't1', undefined)).rejects.toMatchObject({ status: 422 })
  })

  it('recusa arquivo maior que 5 MB', async () => {
    await expect(
      service.upload(customer, 't1', {
        size: 5 * 1024 * 1024 + 1,
        mimeType: 'text/plain',
        originalName: 'a.txt',
        buffer: Buffer.from(''),
      }),
    ).rejects.toMatchObject({ status: 413, code: 'file_too_large' })
  })

  it('recusa tipo não suportado', async () => {
    await expect(
      service.upload(customer, 't1', {
        size: 10,
        mimeType: 'image/gif',
        originalName: 'a.gif',
        buffer: Buffer.from(''),
      }),
    ).rejects.toMatchObject({ status: 415, code: 'unsupported_type' })
  })

  it('não deixa outro cliente enviar', async () => {
    await expect(service.upload(otherCustomer, 't1', undefined)).rejects.toMatchObject({ status: 404 })
  })
})
