/**
 * 原型数据集工厂。
 *
 * 底座阶段只提供空数据集骨架；算例口径（448 间、4100 / 120 / 510.50 / 0.00）
 * 由「mock 数据集与算例口径」模块填充。所有数据都必须带「测试-勿用」前缀。
 */
import type { PrototypeDataset } from './types';

export function createEmptyDataset(): PrototypeDataset {
  return {
    project: {
      id: '测试-勿用·项目-001',
      name: '测试-勿用·时光序',
      city: '测试-勿用·贵阳市',
      buildingCount: 2,
      floorsPerBuilding: 28,
      roomsPerFloor: 8,
      contractedArea: '32015.20',
      firstBatchPriceLow: '16.00',
      firstBatchPriceHigh: '18.00',
      handoverDate: '2026-12-31',
      electricityPrice: null,
    },
    buildings: [],
    rooms: [],
    tenants: [],
    cohabitants: [],
    contracts: [],
    bills: [],
    collections: [],
    checkouts: [],
  };
}

export const EMPTY_DATASET: PrototypeDataset = createEmptyDataset();
