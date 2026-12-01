import { DataTypes } from 'sequelize';

export = (sequelize) => {
  // Transactional Outbox table: domain events are persisted inside the same
  // PostgreSQL ACID transaction as state changes, then relayed to RabbitMQ.
  const OutboxEvent = sequelize.define(
    'OutboxEvent',
    {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
      },
      eventType: {
        type: DataTypes.STRING,
        allowNull: false,
        field: 'event_type',
      },
      payload: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {},
      },
      priority: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },
      publishedAt: {
        type: DataTypes.DATE,
        allowNull: true,
        field: 'published_at',
      },
      attempts: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      lastError: {
        type: DataTypes.TEXT,
        allowNull: true,
        field: 'last_error',
      },
    },
    {
      tableName: 'outbox_events',
      underscored: true,
      indexes: [
        { fields: ['published_at'] },
        { fields: ['event_type'] },
        { fields: ['created_at'] },
      ],
    }
  );

  return OutboxEvent;
};
