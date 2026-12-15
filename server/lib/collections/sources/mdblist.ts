import MDBListAPI, {
  type MDBListMovie,
  type MDBListResponse,
  type MDBListShow,
} from '@server/api/mdblist';
import type PlexAPI from '@server/api/plexapi';
import TmdbAPI from '@server/api/themoviedb';
import {
  isLastTmdbPage,
  TMDB_MAX_PAGE,
} from '@server/api/themoviedb/constants';
import { BaseCollectionSync } from '@server/lib/collections/core/BaseCollectionSync';
import {
  extractErrorCause,
  findPlexItemsByTmdbIds,
  getCollectionMediaType,
  processMissingItemsWithMode,
  type LibraryItemsCache,
} from '@server/lib/collections/core/CollectionUtilities';
import type {
  CollectionItem,
  CollectionOperationResult,
  CollectionSyncOptions,
  FilteringStats,
  MDBListSourceData,
  MDBListTemplateContext,
  MissingItem,
  PlexCollection,
  PlexLookupResult,
  SyncResult,
} from '@server/lib/collections/core/types';
import { CollectionSyncErrorType } from '@server/lib/collections/core/types';
import { resolveActiveTheme } from '@server/lib/collections/program/schedule';
import {
  RandomListManager,
  TMDB_LIST,
} from '@server/lib/collections/utils/RandomListManager';
import type { CollectionConfig } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';

interface MDBListCollectionItem extends CollectionItem {
  tmdbId: number;
}

/**
 * MDBList Collection Sync implementation using the base class
 *
 * Handles MDBList API types (user lists, top lists, custom lists)
 * with auto-request functionality and comprehensive error handling.
 */
export class MDBListCollectionSync extends BaseCollectionSync<'mdblist'> {
  private mdblistClients: Map<string, MDBListAPI> = new Map();
  private dynamicRandomTitle: string | null = null;

  constructor() {
    super('mdblist');
  }

  /**
   * Validate that MDBList API is properly configured
   */
  protected async validateConfiguration(): Promise<void> {
    const settings = getSettings();
    if (!settings.mdblist.apiKey) {
      throw this.createSyncError(
        CollectionSyncErrorType.CONFIGURATION_ERROR,
        'MDBList API key not configured'
      );
    }
  }

  /**
   * Process a single MDBList collection configuration
   */
  protected async processConfiguration(
    config: CollectionConfig,
    plexClient: PlexAPI,
    allCollections: PlexCollection[],
    processedCollectionKeys?: Set<string>,
    libraryCache?: LibraryItemsCache,
    options?: CollectionSyncOptions
  ): Promise<SyncResult> {
    try {
      // Validate configuration
      if (!this.isValidMDBListConfig(config)) {
        throw this.createSyncError(
          CollectionSyncErrorType.CONFIGURATION_ERROR,
          `Invalid MDBList configuration: ${config.name}`
        );
      }

      // Fetch data from MDBList API
      const sourceData = await this.fetchSourceData(
        config,
        options,
        libraryCache
      );

      // Map to standardized format
      const mappedResult = await this.mapSourceDataToItems(
        sourceData,
        config,
        plexClient,
        libraryCache
      );

      // Apply filtering safety net (validation, deduplication, maxItems safety check)
      const { items, missingItems, mappingStats, filteringStats } =
        await this.applyFilteringToMappedItems(mappedResult, config);

      if (await this.redrawIfNearDuplicate(items, config)) {
        this.overlapRedraws++;
        try {
          return await this.processConfiguration(
            config,
            plexClient,
            allCollections,
            processedCollectionKeys,
            libraryCache,
            options
          );
        } finally {
          this.overlapRedraws--;
        }
      }

      // Tag existing items in Radarr/Sonarr (if enabled)
      await this.tagExistingItemsInArr(items, config);

      // Handle placeholder cleanup and process missing items
      const placeholderItems = await this.handlePlaceholdersAndMissingItems(
        items,
        missingItems,
        config,
        plexClient,
        libraryCache,
        missingItems && missingItems.length > 0
          ? () => this.handleAutoRequests(missingItems, config)
          : undefined
      );

      // Add placeholder items to the collection
      let finalItems = items;
      if (placeholderItems.length > 0) {
        finalItems = this.mergePlaceholders(
          items,
          placeholderItems,
          missingItems,
          config
        );
      }

      if (finalItems.length === 0) {
        logger.warn('No items to create collection from', {
          label: 'MDBList Collections',
          configName: config.name,
          originalStatsCount: mappingStats?.original || 0,
          mappedCount: mappingStats?.filtered || 0,
          filteredCount: filteringStats?.filtered || 0,
          removedCount:
            (mappingStats?.removed || 0) + (filteringStats?.removed || 0),
        });
        return { created: 0, updated: 0 };
      }

      // Use the new media type processing strategy
      return await this.processWithMediaTypeStrategy(
        finalItems,
        config,
        plexClient,
        allCollections,
        processedCollectionKeys,
        undefined, // userInfo
        libraryCache,
        missingItems
      );
    } catch (error) {
      // Log detailed error information before rethrowing
      logger.error(`Detailed MDBList collection error for "${config.name}"`, {
        label: 'MDBList Collections',
        configId: config.id,
        configName: config.name,
        subtype: config.subtype,
        errorMessage: error instanceof Error ? error.message : String(error),
        errorStack: error instanceof Error ? error.stack : undefined,
        errorType:
          error instanceof Error ? error.constructor.name : typeof error,
        fullError: JSON.stringify(error, Object.getOwnPropertyNames(error)),
        errorProperties: Object.getOwnPropertyNames(error),
      });

      throw this.createSyncError(
        CollectionSyncErrorType.COLLECTION_ERROR,
        `Failed to process MDBList collection ${config.name}`,
        { configId: config.id, configName: config.name },
        extractErrorCause(error)
      );
    }
  }

  /**
   * Create template context for MDBList collections
   */
  protected async createTemplateContext(
    config: CollectionConfig,
    mediaType: 'movie' | 'tv'
  ): Promise<MDBListTemplateContext> {
    return this.templateEngine.createMDBListContext(
      mediaType,
      'custom'
    ) as MDBListTemplateContext;
  }

  /**
   * Fetch data from MDBList API
   */
  public async fetchSourceData(
    config: CollectionConfig,
    options?: CollectionSyncOptions,
    libraryCache?: LibraryItemsCache
  ): Promise<MDBListSourceData[]> {
    const settings = getSettings();
    const apiKey = settings.mdblist.apiKey;
    if (!apiKey) {
      throw this.createSyncError(
        CollectionSyncErrorType.CONFIGURATION_ERROR,
        'MDBList API key not configured'
      );
    }
    const mdblistClient = this.getMDBListClient(apiKey);
    const listType = this.getListTypeFromSubtype(config.subtype);

    const mdblistData: MDBListSourceData[] = [];

    if (options?.apiTimeout) {
      logger.debug(`API timeout set to ${options.apiTimeout}ms`, {
        label: 'MDBList Collections',
      });
    }

    const mediaType = getCollectionMediaType(config);

    try {
      let listUrl: string;
      if (listType === 'random') {
        const randomResult = await RandomListManager.getRandomUrlWithTitle(
          'mdblist',
          9999,
          mediaType,
          libraryCache,
          config.id,
          resolveActiveTheme(config.program, config.randomTheme)?.theme
        );
        if (!randomResult) {
          throw this.createSyncError(
            CollectionSyncErrorType.CONFIGURATION_ERROR,
            `No random MDBList lists available with ${mediaType} content`
          );
        }
        listUrl = randomResult.url;
        if (config.template === 'DYNAMIC_RANDOM_TITLE') {
          this.dynamicRandomTitle = randomResult.title;
          const prefix = config.dynamicTitlePrefix || '';
          this.deferConfigName(
            config.id,
            prefix ? `${prefix} ${randomResult.title}` : randomResult.title
          );
        }
        logger.info(`Using random MDBList list: ${listUrl}`, {
          label: 'MDBList Collections',
          collection: config.name,
          randomUrl: listUrl,
          listTitle: randomResult.title,
        });
      } else {
        if (!config.mdblistCustomListUrl) {
          throw this.createSyncError(
            CollectionSyncErrorType.CONFIGURATION_ERROR,
            'Custom MDBList list URL is required'
          );
        }
        listUrl = config.mdblistCustomListUrl;
      }

      // A custom TMDB list in a random MDBList row
      const tmdbListId = listUrl.match(TMDB_LIST)?.[1];
      if (tmdbListId) {
        mdblistData.push(
          ...(await this.fetchTmdbList(tmdbListId, mediaType)).map((item) => ({
            item,
            mediaType,
          }))
        );
        return mdblistData;
      }

      // Strip query parameters from URL before calling MDBList API
      const cleanUrl = listUrl.split('?')[0] || listUrl;

      const customListData: MDBListResponse = await mdblistClient.getCustomList(
        cleanUrl,
        {
          limit: 9999,
        }
      );

      // Convert to standardized format
      const targetItems: (MDBListMovie | MDBListShow)[] =
        mediaType === 'movie' ? customListData.movies : customListData.shows;

      mdblistData.push(...targetItems.map((item) => ({ item, mediaType })));

      return mdblistData;
    } catch (error) {
      // Extract a meaningful error message
      let errorMessage: string;
      let originalError: Error;

      if (error instanceof Error) {
        errorMessage = error.message;
        originalError = error;
      } else if (
        typeof error === 'object' &&
        error !== null &&
        'message' in error &&
        typeof (error as { message: unknown }).message === 'string'
      ) {
        errorMessage = (error as { message: string }).message;
        originalError = new Error(errorMessage);
      } else if (typeof error === 'object' && error !== null) {
        // Try to serialize the error object
        try {
          errorMessage = JSON.stringify(error);
          originalError = new Error(errorMessage);
        } catch {
          errorMessage = 'Unknown error (could not serialize error object)';
          originalError = new Error(errorMessage);
        }
      } else {
        errorMessage = String(error);
        originalError = new Error(errorMessage);
      }

      logger.error(`MDBList API error: ${errorMessage}`, {
        label: 'MDBList Collections',
        listType,
        mediaType,
        url: config.mdblistCustomListUrl ?? config.subtype,
        errorType:
          error instanceof Error ? error.constructor.name : typeof error,
      });

      throw this.createSyncError(
        CollectionSyncErrorType.API_ERROR,
        `Failed to fetch data from MDBList API`,
        { listType, mediaType },
        originalError
      );
    }
  }

  /**
   * Map MDBList source data to standardized collection items
   */
  public async mapSourceDataToItems(
    sourceData: MDBListSourceData[],
    config: CollectionConfig,
    plexClient?: PlexAPI,
    libraryCache?: LibraryItemsCache
  ): Promise<{
    items: MDBListCollectionItem[];
    missingItems?: MissingItem[];
    stats?: FilteringStats;
  }> {
    const mappedItems: MDBListCollectionItem[] = [];
    const missingItems: MissingItem[] = [];

    // Extract all TMDB IDs and prepare lookup data
    const mdblistLookups: {
      tmdbId: number;
      mediaType: 'movie' | 'tv';
      title: string;
      year?: number;
      originalPosition: number;
    }[] = [];

    for (let index = 0; index < sourceData.length; index++) {
      const sourceItem = sourceData[index];
      try {
        // MDBList items have id (which is TMDB ID), title, and mediatype
        const item = sourceItem.item;

        if (!item.id) {
          continue;
        }

        // Convert mediatype from 'show' to 'tv' for consistency
        const itemMediaType = item.mediatype === 'show' ? 'tv' : item.mediatype;

        mdblistLookups.push({
          tmdbId: item.id,
          mediaType: itemMediaType as 'movie' | 'tv',
          title: item.title,
          year: item.release_year,
          originalPosition: index + 1, // 1-based position
        });
      } catch (error) {
        logger.warn(`Failed to process MDBList item: ${error}`, {
          label: 'MDBList Collections',
        });
      }
    }

    logger.info(
      `Extracted ${mdblistLookups.length} TMDB IDs from ${sourceData.length} MDBList items`,
      {
        label: 'MDBList Collections',
        sampleIds: mdblistLookups.slice(0, 5).map((l) => ({
          tmdbId: l.tmdbId,
          title: l.title,
          mediaType: l.mediaType,
        })),
      }
    );

    if (mdblistLookups.length === 0) {
      const stats = this.createFilteringStats(sourceData.length, 0, {
        'invalid data': sourceData.length,
      });
      return { items: mappedItems, missingItems, stats };
    }

    // Use direct Plex queries instead of Media table
    let plexLookup: Map<string, PlexLookupResult> = new Map();

    if (plexClient) {
      // Pass target library ID to limit search scope to only the collection's target library
      const targetLibraryId = Array.isArray(config.libraryId)
        ? config.libraryId[0]
        : config.libraryId;
      plexLookup = await findPlexItemsByTmdbIds(
        plexClient,
        mdblistLookups,
        targetLibraryId,
        libraryCache,
        false // Library-scoped search for collection creation
      );
    } else {
      logger.warn('No Plex client provided to mapSourceDataToItems', {
        label: 'MDBList Collections',
      });
    }

    // Process items using the Plex lookup map
    for (const lookup of mdblistLookups) {
      const key = `${lookup.tmdbId}-${lookup.mediaType}`;

      const plexItem = plexLookup.get(key);

      if (plexItem) {
        const mappedItem = {
          ratingKey: plexItem.ratingKey,
          title: plexItem.title,
          type: lookup.mediaType,
          tmdbId: lookup.tmdbId,
          tvdbId: plexItem.tvdbId,
          addedAt: plexItem.addedAt,
          releaseDate: plexItem.releaseDate,
          metadata: {
            libraryKey: plexItem.libraryKey,
            originalPosition: lookup.originalPosition, // CRITICAL: Preserve source order for multi-source interleaving
          },
        };

        mappedItems.push(mappedItem);
      } else {
        // Item exists in MDBList but not in Plex
        missingItems.push({
          tmdbId: lookup.tmdbId,
          mediaType: lookup.mediaType,
          title: lookup.title,
          year: lookup.year,
          originalPosition: lookup.originalPosition,
          source: this.source,
        });
      }
    }

    const stats = this.createFilteringStats(
      sourceData.length,
      mappedItems.length,
      {
        'missing from plex': missingItems.length,
        'invalid data': sourceData.length - mdblistLookups.length,
      }
    );

    return {
      items: mappedItems,
      missingItems,
      stats,
    };
  }

  /**
   * Create collection in Plex
   */
  protected async createCollection(
    items: CollectionItem[],
    mediaType: 'movie' | 'tv',
    collectionName: string,
    plexClient: PlexAPI,
    allCollections: PlexCollection[],
    config: CollectionConfig,
    processedCollectionKeys?: Set<string>
  ): Promise<CollectionOperationResult> {
    try {
      // Use the new standardized approach via BaseCollectionSync
      const result = await this.createOrUpdateCollectionStandardized(
        items,
        collectionName,
        mediaType,
        config,
        plexClient,
        allCollections,
        processedCollectionKeys
      );

      // Update config with rating key if we got one
      this.updateConfigWithRatingKey(config, result.collectionRatingKey);

      return {
        created: result.created,
        updated: result.updated,
        collectionRatingKey: result.collectionRatingKey,
        itemCount: result.itemCount || items.length,
        stats: result.stats,
      };
    } catch (error) {
      throw this.createSyncError(
        CollectionSyncErrorType.COLLECTION_ERROR,
        `Failed to create MDBList collection ${collectionName}`,
        { collectionName, itemCount: items.length },
        error instanceof Error ? error : new Error(String(error))
      );
    }
  }

  // Private helper methods

  private getMDBListClient(apiKey: string): MDBListAPI {
    if (!this.mdblistClients.has(apiKey)) {
      this.mdblistClients.set(apiKey, new MDBListAPI(apiKey));
    }
    const client = this.mdblistClients.get(apiKey);
    if (!client) {
      throw new Error(`Failed to get MDBList client for API key`);
    }
    return client;
  }

  private isValidMDBListConfig(config: CollectionConfig): boolean {
    if (config.type !== 'mdblist' || !config.subtype) {
      return false;
    }

    return config.subtype === 'custom' || config.subtype === 'random';
  }

  /** Items of a TMDB list in MDBList's shape, only this media type */
  private async fetchTmdbList(
    listId: string,
    mediaType: 'movie' | 'tv'
  ): Promise<(MDBListMovie | MDBListShow)[]> {
    const tmdb = new TmdbAPI();
    const items: (MDBListMovie | MDBListShow)[] = [];
    for (let page = 1; page <= TMDB_MAX_PAGE; page++) {
      const data = await tmdb.getList({ listId, page });
      if (!data.items?.length) break;
      for (const item of data.items) {
        const type =
          item.media_type === 'movie' || item.media_type === 'tv'
            ? item.media_type
            : item.title
            ? 'movie'
            : 'tv';
        if (type !== mediaType) continue;
        const date = item.release_date || item.first_air_date || '';
        const base = {
          id: item.id,
          rank: items.length + 1,
          adult: item.adult ? 1 : 0,
          title: item.title || item.name || '',
          imdb_id: '',
          language: item.original_language ?? '',
          release_year: Number(date.slice(0, 4)) || 0,
          spoken_language: '',
        };
        items.push(
          type === 'movie'
            ? { ...base, tvdb_id: null, mediatype: 'movie' }
            : { ...base, tvdb_id: 0, mediatype: 'show' }
        );
      }
      if (isLastTmdbPage(page, data, data.items.length)) break;
    }
    return items;
  }

  private getListTypeFromSubtype(
    subtype: string | undefined
  ): 'custom' | 'random' {
    return subtype === 'random' ? 'random' : 'custom';
  }

  public async generateCollectionNameWithCustom(
    config: CollectionConfig,
    mediaType: 'movie' | 'tv',
    libraryCache?: LibraryItemsCache
  ): Promise<string> {
    if (config.template === 'DYNAMIC_RANDOM_TITLE' && this.dynamicRandomTitle) {
      const prefix = config.dynamicTitlePrefix || '';
      return prefix
        ? `${prefix} ${this.dynamicRandomTitle}`
        : this.dynamicRandomTitle;
    }
    return super.generateCollectionNameWithCustom(
      config,
      mediaType,
      libraryCache
    );
  }

  private async handleAutoRequests(
    missingItems: MissingItem[],
    config: CollectionConfig
  ): Promise<void> {
    // Use the unified download service (routes to Overseerr or direct *arr based on config)
    await processMissingItemsWithMode(missingItems, config, 'mdblist');
  }
}

export default MDBListCollectionSync;
