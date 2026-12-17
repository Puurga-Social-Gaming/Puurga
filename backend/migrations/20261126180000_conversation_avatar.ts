import { QueryInterface, DataTypes } from 'sequelize';

/**
 * Group chat profile image (avatar_url). Null → clients show Puurga logo.
 */
export async function up(queryInterface: QueryInterface): Promise<void> {
  const table = await queryInterface.describeTable('conversations');
  if (!table.avatar_url) {
    await queryInterface.addColumn('conversations', 'avatar_url', {
      type: DataTypes.TEXT,
      allowNull: true,
    });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const table = await queryInterface.describeTable('conversations');
  if (table.avatar_url) {
    await queryInterface.removeColumn('conversations', 'avatar_url');
  }
}
